import { createHash, timingSafeEqual } from "node:crypto";
import {
  enterPortPreview,
  listPortPreviews,
  openPortPreviewLabel,
  portPreviewForGrant,
  portTargetReader,
  resolvePortPreview,
} from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PortPreviewOrigin } from "@rakazo/core/node/dozo-port-preview";
import {
  isPortPreviewLabel,
  isPortPreviewOriginHeader,
  isPortPreviewPath,
  isPortPreviewToken,
  newPortPreviewToken,
  openPortPreviewGrant,
  PORT_PREVIEW_APP_ENTER_PATH,
  PORT_PREVIEW_ENTER_ENDPOINT,
  PORT_PREVIEW_ENTER_PATH,
  PORT_PREVIEW_TARGET_ENDPOINT,
  portPreviewBindHash,
  portPreviewOrigin,
  portPreviewTokenHash,
  portPreviewUrl,
  sealPortPreviewGrant,
} from "@rakazo/core/node/dozo-port-preview";
import type { PrismaClient } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { requestBodyLimit } from "./http/request-body-limit.js";
import { windowCounter } from "./http/window-counter.js";
import type { RouterContext } from "./routes/context.js";

/** The signed-in member of a Space a request's own session is, or null. */
type SessionActor = (request: Request, spaceId?: string | null) => Promise<Actor | null>;

/**
 * The address of one port preview, for a caller who may see it under the same rule as watching the
 * bot's screen: a member of the bot's Space. Only a port the bot opened on the computer's current
 * boot, while it runs; the database alone decides, so asking never wakes the computer. It carries
 * no grant: the preview sends the browser to the app, which makes one with that browser's session.
 */
export async function openPortPreviewAddress(
  ctx: Pick<RouterContext, "deps" | "repos">,
  actor: Actor,
  input: { botId: string; port: number },
  origin = portPreviewOrigin(),
): Promise<string | null> {
  if (!origin) return null;
  const bot = await ctx.repos.getBot(actor, input.botId);
  const computer = bot.computer;
  if (!computer?.providerRef || computer.state !== "running" || !portTargetReader(computer.kind))
    return null;
  const label = await openPortPreviewLabel(ctx.deps.prisma, {
    spaceId: actor.spaceId,
    botId: bot.id,
    computerId: computer.id,
    port: input.port,
  });
  return label ? portPreviewUrl(origin, label, "/") : null;
}

export async function listPortPreviewPorts(
  ctx: Pick<RouterContext, "deps" | "repos">,
  actor: Actor,
  botId: string,
  origin = portPreviewOrigin(),
): Promise<number[]> {
  if (!origin) return [];
  const bot = await ctx.repos.getBot(actor, botId);
  if (!portTargetReader(bot.computer?.kind)) return [];
  return listPortPreviews(ctx.deps.prisma, { spaceId: actor.spaceId, botId: bot.id });
}

/** Opens one person may ask for in a minute: far past a person clicking, short of a flood. */
export const PORT_PREVIEW_OPENS_PER_MINUTE = 30;
/** Refused grants and sessions one preview label may draw in a minute before it is not even looked up. */
export const PORT_PREVIEW_REFUSALS_PER_MINUTE = 120;
const MINUTE_MS = 60_000;

export function dozoPortPreviewRoutes(ctx: RouterContext) {
  const { authed } = ctx;
  const opens = windowCounter(MINUTE_MS);
  return {
    dozoPortPreview: {
      list: authed.dozoPortPreview.list.handler(async ({ context, input }) => ({
        ports: await listPortPreviewPorts(ctx, context.actor, input.botId),
      })),
      open: authed.dozoPortPreview.open.handler(async ({ context, input }) => {
        if (opens(`user:${context.actor.userId}`) > PORT_PREVIEW_OPENS_PER_MINUTE)
          throw new ClientError("TOO_MANY_REQUESTS", "Too many previews opened. Try again soon.");
        return { url: await openPortPreviewAddress(ctx, context.actor, input) };
      }),
    },
  };
}

/** The request's JSON body, or null for one that is not JSON, which is refused like a bad grant. */
async function jsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/** Refusals per key in a fixed window, bounded: a full table starts over rather than grow. */
export function refusalWindow(limit: number, windowMs: number, now: () => number = Date.now) {
  const counts = new Map<string, { start: number; count: number }>();
  const current = (key: string) => {
    const entry = counts.get(key);
    if (entry && now() - entry.start < windowMs) return entry;
    counts.delete(key);
    return undefined;
  };
  return {
    note(key: string) {
      const entry = current(key);
      if (entry) entry.count += 1;
      else {
        if (counts.size >= 10_000) counts.clear();
        counts.set(key, { start: now(), count: 1 });
      }
    },
    full: (key: string) => (current(key)?.count ?? 0) >= limit,
  };
}

function fromWebServer(c: Context, secret: string) {
  const supplied = Buffer.from(c.req.header("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return (
    Boolean(secret) &&
    supplied.length > 0 &&
    timingSafeEqual(
      createHash("sha256").update(supplied).digest(),
      createHash("sha256").update(expected).digest(),
    )
  );
}

/**
 * What the web server asks before it lets a preview request through: `enter` turns a grant into
 * the session its cookie carries, `target` names where one request goes. Both answer the web
 * server alone (it holds the screen proxy secret) and only while previews are configured. 403 is a
 * refusal, 503 a computer that is not running, 502 a server that does not answer from outside.
 */
export function mountDozoPortPreview(
  app: Hono,
  prisma: PrismaClient,
  secret: string,
  sessionActor: SessionActor,
  origin: PortPreviewOrigin | null = portPreviewOrigin(),
) {
  if (!origin) return;
  // A label that keeps drawing refusals (made-up sessions or grants) is not looked up again for
  // the rest of the minute; counted per label, so other previews never wait.
  const refusals = refusalWindow(PORT_PREVIEW_REFUSALS_PER_MINUTE, MINUTE_MS);
  const refuse = (c: Context, label: unknown) => {
    if (typeof label === "string") refusals.note(label);
    return c.body(null, 403);
  };
  const opens = windowCounter(MINUTE_MS);
  // On the app's own origin, as a top-level page: the browser's own app session asks for a grant
  // to one registered label, bound to the cookie the preview set in this same browser. It sends the
  // browser back to that preview only; anything else goes to the app's start, where a person who
  // is not signed in signs in.
  app.get(PORT_PREVIEW_APP_ENTER_PATH, async (c) => {
    c.header("cache-control", "no-store");
    c.header("referrer-policy", "no-referrer");
    const toApp = () => c.redirect("/", 302);
    const dest = c.req.header("sec-fetch-dest");
    if (dest !== undefined && dest !== "document") return c.body(null, 403);
    const label = c.req.query("label");
    const bindHash = c.req.query("h") ?? "";
    const path = c.req.query("p") ?? "/";
    if (!isPortPreviewLabel(label) || !/^[0-9a-f]{64}$/.test(bindHash)) return toApp();
    // A path that could not stand in the way back is said to be wrong, not dropped.
    if (!isPortPreviewPath(path)) return c.text("This address cannot be opened in a preview.", 400);
    if (refusals.full(label)) return c.body(null, 429);
    const preview = await runAsSystem("find a port preview to enter", () =>
      portPreviewForGrant(prisma, label),
    );
    if (!preview) {
      refusals.note(label);
      return toApp();
    }
    const actor = await sessionActor(c.req.raw, preview.spaceId);
    if (!actor) return toApp();
    if (opens(`user:${actor.userId}`) > PORT_PREVIEW_OPENS_PER_MINUTE) return c.body(null, 429);
    const grant = sealPortPreviewGrant(secret, {
      userId: actor.userId,
      spaceId: preview.spaceId,
      botId: preview.botId,
      label,
      port: preview.port,
      computerId: preview.computerId,
      botGeneration: preview.botGeneration,
      computerGeneration: preview.computerGeneration,
      bindHash,
      path,
    });
    return c.redirect(portPreviewUrl(origin, label, `${PORT_PREVIEW_ENTER_PATH}?g=${grant}`), 302);
  });
  app.post(PORT_PREVIEW_ENTER_ENDPOINT, requestBodyLimit(8 * 1024), async (c) => {
    c.header("cache-control", "no-store");
    if (!fromWebServer(c, secret)) return c.body(null, 403);
    const body = (await jsonBody(c)) as {
      label?: unknown;
      grant?: unknown;
      bind?: unknown;
    } | null;
    if (typeof body?.label === "string" && refusals.full(body.label)) return c.body(null, 429);
    const grant = openPortPreviewGrant(secret, body?.grant);
    // A grant made for another browser, or carried here without its bind cookie, is refused.
    if (
      !grant ||
      grant.label !== body?.label ||
      !isPortPreviewToken(body?.bind) ||
      portPreviewBindHash(body.bind) !== grant.bindHash
    )
      return refuse(c, body?.label);
    const token = newPortPreviewToken();
    const entry = await runAsSystem("enter a port preview", () =>
      enterPortPreview(prisma, grant, portPreviewTokenHash(token)),
    );
    if (entry === "created") return c.json({ token, path: grant.path });
    return entry === "asleep" ? c.body(null, 503) : refuse(c, grant.label);
  });
  app.post(PORT_PREVIEW_TARGET_ENDPOINT, requestBodyLimit(8 * 1024), async (c) => {
    c.header("cache-control", "no-store");
    if (!fromWebServer(c, secret)) return c.body(null, 403);
    const body = (await jsonBody(c)) as { label?: unknown; token?: unknown } | null;
    if (!isPortPreviewLabel(body?.label) || !isPortPreviewToken(body?.token))
      return refuse(c, body?.label);
    const { label, token } = body;
    if (refusals.full(label)) return c.body(null, 429);
    const resolved = await runAsSystem("resolve a port preview", () =>
      resolvePortPreview(prisma, label, portPreviewTokenHash(token)),
    );
    if (resolved.state === "open") return c.json(resolved.target);
    if (resolved.state === "refused") return refuse(c, label);
    return c.body(null, resolved.state === "asleep" ? 503 : 502);
  });
}

/**
 * Previews share the app's site, so the browser sends the app's SameSite=Lax cookies with what a
 * preview page sends it. Before CORS, sessions or any route read it, the app refuses every request
 * a preview origin sends, and every same-site request that names no origin unless it is a top-level
 * page whose referrer shows the app itself or the marketing site sent it. A referrer a page can
 * withhold, so its absence is a refusal. The one exception is the app's own entry to a preview,
 * which a preview sends a visitor to and which is safe from anyone: its grant only works in the
 * browser that asked.
 */
export function portPreviewOriginGuard(
  webOrigin?: string,
  origin: PortPreviewOrigin | null = portPreviewOrigin(),
  siteOrigin = process.env.DOZO_SITE_ORIGIN,
): MiddlewareHandler {
  const trusted = new Set(
    [webOrigin, siteOrigin].flatMap((value) => {
      try {
        return value ? [new URL(value).origin] : [];
      } catch {
        return [];
      }
    }),
  );
  return async (c, next) => {
    if (!origin) return next();
    const header = c.req.header("origin");
    if (isPortPreviewOriginHeader(origin, header)) return c.text("Forbidden", 403);
    if (
      c.req.header("sec-fetch-site") === "same-site" &&
      (header === undefined || header === "null") &&
      c.req.path !== PORT_PREVIEW_APP_ENTER_PATH &&
      !(
        c.req.header("sec-fetch-mode") === "navigate" &&
        c.req.header("sec-fetch-dest") === "document" &&
        trusted.has(refererOrigin(c.req.header("referer")))
      )
    )
      return c.text("Forbidden", 403);
    await next();
  };
}

function refererOrigin(referer: string | undefined) {
  try {
    return referer ? new URL(referer).origin : "";
  } catch {
    return "";
  }
}

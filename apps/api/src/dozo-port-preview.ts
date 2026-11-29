import { createHash, timingSafeEqual } from "node:crypto";
import {
  enterPortPreview,
  listPortPreviews,
  openPortPreviewLabel,
  portTargetReader,
  resolvePortPreview,
} from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PortPreviewOrigin } from "@rakazo/core/node/dozo-port-preview";
import {
  isPortPreviewLabel,
  isPortPreviewOriginHeader,
  isPortPreviewToken,
  newPortPreviewToken,
  openPortPreviewGrant,
  PORT_PREVIEW_ENTER_ENDPOINT,
  PORT_PREVIEW_ENTER_PATH,
  PORT_PREVIEW_TARGET_ENDPOINT,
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

/**
 * A single-use address into one port preview for the caller, under the same rule as watching the
 * bot's screen: a member of the bot's Space. Only a port the bot opened on the computer's current
 * boot, while it runs; the database alone decides, so asking never wakes the computer.
 */
export async function openPortPreviewAddress(
  ctx: Pick<RouterContext, "deps" | "repos">,
  actor: Actor,
  input: { botId: string; port: number },
  origin = portPreviewOrigin(),
): Promise<string | null> {
  const secret = ctx.deps.env.screenProxySecret;
  if (!origin || !secret) return null;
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
  if (!label) return null;
  const grant = sealPortPreviewGrant(secret, {
    userId: actor.userId,
    spaceId: actor.spaceId,
    botId: bot.id,
    label,
    port: input.port,
    computerId: computer.id,
    botGeneration: bot.screenGeneration,
    computerGeneration: computer.screenGeneration,
  });
  return portPreviewUrl(origin, label, `${PORT_PREVIEW_ENTER_PATH}?g=${grant}`);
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
  app.post(PORT_PREVIEW_ENTER_ENDPOINT, requestBodyLimit(8 * 1024), async (c) => {
    c.header("cache-control", "no-store");
    if (!fromWebServer(c, secret)) return c.body(null, 403);
    const body = (await jsonBody(c)) as { label?: unknown; grant?: unknown } | null;
    if (typeof body?.label === "string" && refusals.full(body.label)) return c.body(null, 429);
    const grant = openPortPreviewGrant(secret, body?.grant);
    if (!grant || grant.label !== body?.label) return refuse(c, body?.label);
    const token = newPortPreviewToken();
    const entry = await runAsSystem("enter a port preview", () =>
      enterPortPreview(prisma, grant, portPreviewTokenHash(token)),
    );
    if (entry === "created") return c.json({ token });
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
 * preview page sends it. The app refuses every request a preview origin sends, and a same-site
 * request whose origin a redirect hid, before CORS, sessions or any route reads it. A same-site
 * request that names no origin (an image, a script, a frame) is refused too unless it opens a page
 * at the top: the app's own pages are same-origin, and a top-level page carries the same Lax
 * cookies from any site, so only that one adds nothing a preview could not do from elsewhere.
 */
export function portPreviewOriginGuard(
  origin: PortPreviewOrigin | null = portPreviewOrigin(),
): MiddlewareHandler {
  return async (c, next) => {
    const header = c.req.header("origin");
    if (
      origin &&
      (isPortPreviewOriginHeader(origin, header) ||
        (c.req.header("sec-fetch-site") === "same-site" &&
          (header === "null" ||
            c.req.header("sec-fetch-mode") !== "navigate" ||
            c.req.header("sec-fetch-dest") !== "document")))
    )
      return c.text("Forbidden", 403);
    await next();
  };
}

import type { AgentToolExecutionResult, ComputerRef } from "@rakazo/adapter-kit";
import { errorMessage, isRecord, redactSecrets } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import {
  browserActFromTool,
  browserNavigateFromTool,
  browserResultForModel,
  browserSnapshotFromTool,
  redactBrowserResult,
} from "./browser/browser-tools.js";
import { BROWSER_SITE_REQUEST } from "./dozo-browser-sign-in.tool-definition.js";
import type { DeviceBrowserEvent } from "./dozo-device-browser.js";
import {
  DeviceBrowserProvider,
  PICTURE_REFUSED_NOTE,
  PictureRefusedError,
} from "./dozo-device-browser.js";
import { deviceFillOptions } from "./dozo-device-fill.js";
import { filesWithoutComputer } from "./dozo-no-computer.js";
import { runCameByToken } from "./dozo-token-run.js";
import type { Route } from "./dozo-user-browser-gate.js";
import {
  APPROVED_DEVICE,
  pageSite,
  userBrowserAsk,
  userBrowserRoute,
} from "./dozo-user-browser-gate.js";
import { MOVED, refusal } from "./dozo-user-browser-refusal.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ToolCall } from "./runs/tools/run-tool-gate.js";
import { pageBrowserTool as computerPageBrowserTool } from "./runs/tools/run-tools-computer.js";

/**
 * The page tools (`browser_navigate`, `browser_snapshot`, `browser_act`) on the user's own
 * computer: when the person who started the run has their desktop app connected and it declared
 * a browser, these tools drive a browser of the bot's own there (dozo-device-browser.ts), the same
 * tools with the same results as on the bot's computer. Only in the person's own chat runs
 * (`userComputerOwner`), never in a run a token's message reached. The first use by a bot on a
 * computer asks, and so does its first action on each site; a later sign-in flow builds on that.
 */
export const USER_BROWSER_NOTE =
  "This browser is your own, on the user's computer, in a window they can see. If a site needs signing in, ask the user to sign in there themselves, then continue.";
const UNAVAILABLE =
  "The user's computer is not connected, so its browser cannot be used now. Ask them to open the desktop app if the task needs it.";

/** Opening or changing a page normally also reads it. Until allowed, check only the destination. */
class BrowserWithoutRead extends DeviceBrowserProvider {
  protected override async page() {
    const { url } = await this.where();
    return { url, title: "", tree: "", elements: [] };
  }

  protected override pageNotice() {
    super.pageNotice();
    return {};
  }
}

const providers = new WeakMap<
  RunContext,
  { deviceId: string; canRead: boolean; chosen: boolean; provider: DeviceBrowserProvider }
>();

function approvedDevice(call: ToolCall) {
  const request = call.applied?.effect.request;
  return isRecord(request) && request[APPROVED_DEVICE] !== undefined
    ? request[APPROVED_DEVICE]
    : call.args[APPROVED_DEVICE];
}

async function lastValue<T>(values: AsyncIterable<T>): Promise<T> {
  let result: { value: T } | undefined;
  for await (const value of values) result = { value };
  if (!result) throw new Error("no response");
  return result.value;
}

/** Provisioning may wait on the desktop. Recheck the selection before sending any page commands. */
async function provision(ctx: RunContext, route: Route): Promise<boolean> {
  await lastValue(
    route.devices.request(
      route.owner,
      { method: "provision", botId: ctx.bot.id, runId: ctx.runId },
      ctx.context.signal,
      route.deviceId,
    ),
  );
  if (!route.chosen) return true;
  const current = await userBrowserRoute(ctx, route.deviceId);
  return Boolean(
    current &&
      current.owner === route.owner &&
      (!route.passwords || current.passwords) &&
      !(await runCameByToken(ctx)),
  );
}

/** The run's browser on that computer, one per run so it keeps what the page said. */
function providerFor(ctx: RunContext, route: Route, canRead: boolean): DeviceBrowserProvider {
  const known = providers.get(ctx);
  if (
    known?.deviceId === route.deviceId &&
    known.canRead === canRead &&
    known.chosen === route.chosen
  )
    return known.provider;
  const Browser = canRead ? DeviceBrowserProvider : BrowserWithoutRead;
  const provider = new Browser(
    (command) =>
      lastValue(
        route.devices.request<{ result?: unknown; events?: DeviceBrowserEvent[] }>(
          route.owner,
          {
            method: "pageBrowser",
            botId: ctx.bot.id,
            botName: ctx.bot.name,
            runId: ctx.runId,
            command,
          },
          ctx.context.signal,
          route.deviceId,
        ),
      ),
    // A login linked to the computer's password manager is filled there, from the node, the site and
    // the handle: no value is sent, and none comes back.
    (fill) =>
      lastValue(
        route.devices.request(
          route.owner,
          { method: "pageBrowserFillLogin", botId: ctx.bot.id, runId: ctx.runId, ...fill },
          ctx.context.signal,
          route.deviceId,
        ),
      ),
    route.chosen,
  );
  providers.set(ctx, { deviceId: route.deviceId, canRead, chosen: route.chosen, provider });
  return provider;
}

/**
 * The page tools' handler: the user's own browser when the run reaches one, otherwise the bot's
 * computer as upstream has it. A run without a computer of its own whose user's computer went away
 * says so instead of starting a computer it does not have.
 */
export async function pageBrowserTool(ctx: RunContext, call: ToolCall) {
  const route = await userBrowserRoute(ctx, approvedDevice(call));
  if (route === false) return call.finish({ error: UNAVAILABLE });
  if (route) return userBrowserTool(ctx, call, route);
  if (ctx.source.userComputerOwner && filesWithoutComputer(ctx.computer.stored))
    return call.finish({ error: UNAVAILABLE });
  return computerPageBrowserTool(ctx, call);
}

async function userBrowserTool(ctx: RunContext, call: ToolCall, route: Route) {
  const { name, args } = call;
  const refused = await refusal(ctx, call, route);
  if (refused) return refused;
  const asked = userBrowserAsk(args)!;
  // After a manual sign-in the first card permits using the browser, without naming a site.
  // Let the next call ask about the actual page before reading anything from it.
  if (route.chosen && asked.browser && name === "browser_snapshot")
    return call.finish({ needsSiteApproval: true, note: BROWSER_SITE_REQUEST });
  const { signal } = ctx.context;
  const first = providers.get(ctx)?.deviceId !== route.deviceId;
  const provider = providerFor(ctx, route, asked.canRead);
  const computer: ComputerRef = {
    id: `user-device-${route.deviceId}`,
    botId: ctx.bot.id,
    kind: "user-device",
    providerRef: route.deviceId,
  };
  // Only a computer that declared passwords fills a linked login; no other saved login, card or
  // upload reaches this browser yet.
  const options = {
    desktopTools: false,
    ...(route.passwords ? deviceFillOptions(ctx, call, route.deviceId, provider) : {}),
  };
  let result: unknown;
  try {
    if (!(await provision(ctx, route))) return call.finish({ error: UNAVAILABLE });
    result =
      name === "browser_navigate"
        ? await browserNavigateFromTool(provider, computer, ctx.context, args, options)
        : name === "browser_snapshot"
          ? await browserSnapshotFromTool(provider, computer, ctx.context, args, options)
          : await (async () => {
              provider.expectedSite = asked.site || undefined;
              return browserActFromTool(provider, computer, ctx.context, args, options);
            })();
  } catch (error) {
    if (signal.aborted) throw error;
    const reason = redactSecrets(errorMessage(error, "failed"), ctx.secrets);
    return call.finish({ error: `The browser on the user's computer did not finish: ${reason}` });
  }
  const page = redactBrowserResult(result, [...ctx.secrets]) as {
    url?: unknown;
    error?: unknown;
    note?: unknown;
  };
  // What a call returns is the page it ended on: only a page of the site it was approved for is
  // given. A look at a page another thread's run moved elsewhere (a blank one included) is
  // refused; a navigation or action that ended on another site (a redirect, a link, a form) says
  // where, and that site is read only once it is asked about.
  const now = typeof page.url === "string" ? pageSite(page.url) : "";
  if (typeof page.url === "string" && page.url) ctx.state.pageUrl = page.url;
  if (route.chosen && asked.site && !now && typeof page.url === "string")
    return call.finish({ error: MOVED });
  if (now && now !== asked.site) {
    if (name === "browser_snapshot") return call.finish({ error: MOVED });
    return call.finish({
      error: `The page went on to ${now}, which is not shown here until the user allows reading it: call browser_snapshot to ask.`,
    });
  }
  if (!asked.canRead && (name !== "browser_navigate" || page.url !== args.url)) delete page.url;
  if (first) page.note = [USER_BROWSER_NOTE, page.note].filter(Boolean).join(" ");
  let image: string | undefined;
  if (name === "browser_snapshot" && asked.canRead && !page.error && ctx.computer.acceptsImages) {
    image = await bestEffort(
      "take a picture of the page in the user's browser",
      provider.screenshot(asked.site).catch((error: unknown) => {
        // Expected while a filled password is on the page: the model is told, nothing is logged.
        if (error instanceof PictureRefusedError) {
          page.note = [page.note, PICTURE_REFUSED_NOTE].filter(Boolean).join(" ");
          return undefined;
        }
        throw errorKindOnly(error);
      }),
    );
  }
  const formatted = browserResultForModel(page);
  return call.finish(image ? withScreenshot(formatted, image) : formatted);
}

/**
 * The failure of a call about the user's page, with its message dropped: it can carry the page's
 * address or words, which the log must not. A cancellation stays one.
 */
function errorKindOnly(error: unknown): Error {
  const kind = error instanceof Error ? error.name : "Error";
  if (kind === "AbortError") return Object.assign(new Error(kind), { name: kind });
  return new Error(`the user's browser could not answer (${kind})`);
}

/** A snapshot with what the page looks like, for a model that can see; as it was if too long. */
function withScreenshot(result: unknown, data: string): unknown {
  const shown = result as AgentToolExecutionResult;
  if (shown?.kind !== "agent_tool_result") return result;
  return {
    ...shown,
    content: [...shown.content, { type: "image", data, mimeType: "image/jpeg" }],
  };
}

/**
 * browser_sign_in: the person signs in to a site themselves in the bot's browser on their
 * computer. The app there opens the site's home page and shows them Done and Cancel; nothing of
 * the page reaches the server until they answer, and the bot learns only whether they signed in.
 */
export async function userBrowserSignIn(ctx: RunContext, call: ToolCall) {
  const route = await userBrowserRoute(ctx, approvedDevice(call));
  if (!route) return call.finish({ error: UNAVAILABLE });
  if (userBrowserAsk(call.args)?.site === "")
    return call.finish({ error: "Name the site to sign in to, such as x.com." });
  const refused = await refusal(ctx, call, route);
  if (refused) return refused;
  const asked = userBrowserAsk(call.args)!;
  const { signal } = ctx.context;
  try {
    if (!(await provision(ctx, route))) return call.finish({ error: UNAVAILABLE });
    const answer = await lastValue(
      route.devices.request<{ signedIn?: unknown }>(
        route.owner,
        {
          method: "pageBrowserSignIn",
          botId: ctx.bot.id,
          botName: ctx.bot.name,
          runId: ctx.runId,
          site: asked.site,
        },
        signal,
        route.deviceId,
      ),
    );
    return call.finish({ site: asked.site, signedIn: answer.signedIn === true });
  } catch (error) {
    if (signal.aborted) throw error;
    const reason = redactSecrets(errorMessage(error, "failed"), ctx.secrets);
    return call.finish({ error: `The user's computer did not finish the sign-in: ${reason}` });
  }
}

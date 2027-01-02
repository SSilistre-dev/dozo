import type {
  AdapterContext,
  BrowserProvider,
  ComputerActionRequest,
  ComputerRef,
  SandboxProvider,
} from "@rakazo/adapter-kit";
import { lockSites } from "./dozo-locked-sites.js";
import {
  signedInFront,
  signedInHere,
  signedInPass,
  signedInRunFromOutside,
} from "./dozo-signed-in-gate.js";
import type { HeldSite } from "./dozo-signed-in-sites.js";
import { signedInSitesOn, siteAmong } from "./dozo-signed-in-sites.js";
import { routesToUserBrowser } from "./dozo-user-browser-gate.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ToolCall, ToolHandler } from "./runs/tools/run-tool-gate.js";

/**
 * Keeps one call to what dozo-signed-in-gate.ts let through, while it runs: a link, a redirect or a
 * typed address can take the browser to a site the person was not asked about. Nothing more is done
 * there, and in a run that may not read the site, its page is not given back either.
 */
const GUARDED = new Set([
  "browser_navigate",
  "browser_snapshot",
  "browser_act",
  "browser_run",
  "computer_observe",
  "computer_act",
  "attach_file",
]);
/** Screen steps that change nothing on a page. */
const PASSIVE_STEPS = new Set(["wait", "move"]);

class SignedInStop extends Error {
  constructor(
    site: string | undefined,
    readonly completed: number,
  ) {
    super(
      site
        ? `The browser is on ${site}, where the user is signed in, so nothing more was done there. Call the tool again to ask them.`
        : "The bot's browser could not be checked, so nothing more was done. Look at the screen and try again.",
    );
  }
}

const withheld = (site: string) =>
  `The page is now on ${site}, where the user is signed in, so it is not shown. Call browser_snapshot to ask them.`;

export const guardSignedIn =
  (handler: ToolHandler): ToolHandler =>
  (ctx, call) =>
    runGuarded(ctx, call, handler);

async function runGuarded(ctx: RunContext, call: ToolCall, handler: ToolHandler): Promise<unknown> {
  if (!GUARDED.has(call.name) || !signedInSitesOn()) return handler(ctx, call);
  if (await routesToUserBrowser(ctx, call.name)) return handler(ctx, call);
  const outside = await signedInRunFromOutside(ctx);
  const pass = signedInPass(call.args);
  // Nothing is done on a closed site, and nothing of a hidden one is given back.
  const closed = (await signedInHere(ctx, outside)).filter(
    ({ site, page }) => !page && !pass.includes(site),
  );
  if (!closed.length) return handler(ctx, call);
  const hidden = closed.filter(({ mine }) => outside || !mine);
  const guarded: RunContext = Object.create(ctx, {
    providers: {
      value: Object.create(ctx.providers, {
        browser: { value: guardedBrowser(ctx.providers.browser, closed, hidden) },
      }),
    },
    deps: {
      value: Object.create(ctx.deps, { sandbox: { value: guardedScreen(ctx, closed, hidden) } }),
    },
  });
  try {
    return await handler(guarded, call);
  } catch (error) {
    if (!(error instanceof SignedInStop)) throw error;
    return call.finish({ ok: false, completed: error.completed, error: error.message });
  }
}

/** The one of these sites a page result is on, or shows in a frame (its headers name each frame's site). */
function siteIn(result: { url?: string; tree?: string }, sites: readonly HeldSite[]) {
  const frames = (result.tree ?? "").matchAll(/\[frame (https?:[^\]\s]+)\]/g);
  for (const url of [result.url, ...[...frames].map(([, address]) => address)]) {
    const site = siteAmong(url, sites);
    if (site) return site.site;
  }
  return undefined;
}

function guardedBrowser(
  raw: BrowserProvider,
  closed: readonly HeldSite[],
  hidden: readonly HeldSite[],
): BrowserProvider {
  const locks = closed.map(({ site }) => site);
  /** The result, or in its place what says why it is kept back. */
  const shown = <T extends { url?: string; tree?: string }>(
    result: T,
    instead: (page: { url: string; title: string; error: string }) => T,
  ): T => {
    const site = siteIn(result, hidden);
    return site ? instead({ url: `https://${site}/`, title: "", error: withheld(site) }) : result;
  };
  return {
    describe: () => raw.describe(),
    navigate: async (...input) => shown(await raw.navigate(...input), (page) => page),
    snapshot: async (...input) =>
      shown(await raw.snapshot(...input), (page) => ({ ...page, tree: "", elements: [] })),
    act: async (computer, request, context) => {
      const result = await raw.act(computer, request, lockSites(context, locks));
      const { completed } = result;
      return shown(result, (page) => ({ ...page, ok: false, completed, uncertain: false }));
    },
    ...(raw.run && {
      run: async (computer, request, context) =>
        shown(await raw.run!(computer, request, lockSites(context, locks)), (page) => ({
          ...page,
          ok: false,
          uncertain: false,
        })),
    }),
    ...(raw.purchaseCheck && { purchaseCheck: (...input) => raw.purchaseCheck!(...input) }),
  };
}

/** The screen, used one step at a time with a look at the browser before each. */
function guardedScreen(
  ctx: RunContext,
  closed: readonly HeldSite[],
  hidden: readonly HeldSite[],
): SandboxProvider {
  const { sandbox } = ctx.deps;
  const stopOn = async (sites: readonly HeldSite[], completed: number, context: AdapterContext) => {
    if (!sites.length) return;
    const front = await signedInFront(ctx, sites, context);
    if (!front || front.shown.length) throw new SignedInStop(front?.shown[0], completed);
  };
  const observe = async (computer: ComputerRef, context: AdapterContext, completed = 0) => {
    const observation = await sandbox.observe(computer, context);
    // Looked at after the picture, so a page that arrived just before it counts.
    await stopOn(hidden, completed, context);
    return observation;
  };
  const act = async (
    computer: ComputerRef,
    request: ComputerActionRequest,
    context: AdapterContext,
  ) => {
    let completed = 0;
    for (const action of request.actions) {
      if (!PASSIVE_STEPS.has(action.kind)) await stopOn(closed, completed, context);
      const last = completed === request.actions.length - 1;
      await sandbox.act(
        computer,
        { actions: [action], observe: false, ...(last && { settleMs: request.settleMs }) },
        context,
      );
      completed += 1;
    }
    return request.observe === false
      ? { completed }
      : { completed, observation: await observe(computer, context, completed) };
  };
  return new Proxy(sandbox, {
    get(target, key) {
      if (key === "act") return act;
      if (key === "observe")
        return (computer: ComputerRef, context: AdapterContext) => observe(computer, context);
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

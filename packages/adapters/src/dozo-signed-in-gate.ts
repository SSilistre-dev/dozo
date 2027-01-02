import type { AdapterContext } from "@rakazo/adapter-kit";
import type { MessageBlock } from "@rakazo/contracts";
import { browserRunRequiresApproval, redactSecrets, sliceWellFormed } from "@rakazo/core";
import { normalizedHttpUrl } from "@rakazo/core/egress";
import { getLogger } from "@rakazo/logging";
import { dozoTruncate } from "./dozo-approval-cut.js";
import { dozoRefuseCall, dozoRunStartedFromOutside } from "./dozo-command-gate.js";
import type { HeldSite, SignedInAllowed, SignInAsker } from "./dozo-signed-in-sites.js";
import { allowSignedIn, heldSites, signedInSitesOn, siteAmong } from "./dozo-signed-in-sites.js";
import type { FrontPage } from "./dozo-site-sessions.js";
import { readFrontPage } from "./dozo-site-sessions.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import { isRunTainted } from "./runs/assembly/run-context.js";
import type { ToolRequest } from "./runs/tools/run-tool-request.js";
import { commandWatchFromTool } from "./tools/schedule-tools.js";

/**
 * What the bot asks before it uses a site its member is signed in to in the browser of the bot's
 * computer, in every approval mode (dozo-signed-in-sites.ts holds the sites and the answers):
 *
 * - In the member's own run, working on such a site asks once per site and chat. Opening and
 *   reading it do not.
 * - In a run someone else's text started, or the member did not start, any use of the site asks,
 *   and the answer holds for that run alone.
 * - In another person's run the site is refused: only the person signed in there can allow it, and
 *   a card goes to the run's own member.
 * - A command could reach the browser too, so one that does more than read asks as well, once
 *   outside content is in the run.
 * - The folder the browser keeps its data in is never read, copied or sent.
 *
 * The gate looks at the page once. What changes while a call runs is held by
 * dozo-signed-in-guard.ts and by the page browser in the computer.
 */
export const SIGNED_IN = "signedInUse";

type Plan = "ask" | "allow" | "judge" | "deny";
type Touch = { kind: "open"; url: string } | { kind: "read" | "act"; screen: boolean };

interface SignedInCall {
  name: string;
  args: Record<string, unknown>;
  viaConnector: boolean;
  /** The replay after someone answered its card. */
  approved: boolean;
  /** Why it counts as a command or input, from dozoHostedCommandHold. */
  hold: string | undefined;
  request?: Partial<Pick<ToolRequest, "purchase" | "cardUse" | "loginUse">>;
}

/** What a card asked, kept with the call's effect so its replay allows that and no more. */
interface Ask {
  allowed: SignedInAllowed;
  sites: string[];
  /** The answer holds for this run alone. */
  once: boolean;
}

/** The home folder the browser keeps its data in (browserProfilePathForScreen). */
const PROFILE_FOLDER = ".browser-profiles";
const asks = new WeakMap<Record<string, unknown>, Ask>();
/** Sites a call may use because its own card (a payment, a saved login) named what it does. */
const passes = new WeakMap<Record<string, unknown>, readonly string[]>();

export const signedInPass = (args: Record<string, unknown>) => passes.get(args) ?? [];

/** Whether someone else's words may be behind this run, so an answer given in the chat is not for it. */
export async function signedInRunFromOutside(ctx: RunContext): Promise<boolean> {
  const { source, run } = ctx;
  if (!source.ownerStartedRun && run.trigger !== "routine" && run.trigger !== "messaging")
    return true;
  if (source.nonOwnerMessagingRun || source.senderUnverified) return true;
  return dozoRunStartedFromOutside(ctx);
}

/** Who asks, and for how long an answer holds. */
function askerOf(ctx: RunContext, outside: boolean): SignInAsker {
  return {
    userId: ctx.run.userId,
    threadId: ctx.thread.id,
    runId: outside ? ctx.runId : "",
  };
}

/** The sites someone is signed in to in this bot's browser. Asked only while the server has it on. */
export async function signedInHere(ctx: RunContext, outside: boolean): Promise<HeldSite[]> {
  const computerId = ctx.computer.stored?.id;
  if (!computerId) return [];
  return heldSites(ctx.deps.prisma, { computerId, botId: ctx.bot.id }, askerOf(ctx, outside));
}

/** What the browser shows now, or nothing when it cannot be told. */
export async function signedInFront(
  ctx: RunContext,
  sites: readonly HeldSite[],
  context: AdapterContext = ctx.context,
): Promise<FrontPage | undefined> {
  const computer = await ctx.computer.get("tool");
  try {
    return await readFrontPage(
      ctx.deps.sandbox,
      computer,
      ctx.bot.id,
      sites.map(({ site }) => site),
      context,
    );
  } catch (error) {
    context.signal.throwIfAborted();
    getLogger().warn("the page a bot's browser shows could not be read", {
      errorName: error instanceof Error ? error.name : typeof error,
    });
    return undefined;
  }
}

/** What a call does to the browser's pages, or nothing. */
function touches({ name, args }: SignedInCall): Touch | undefined {
  if (name === "browser_navigate" || name === "open_path") {
    const target = String((name === "open_path" ? args.path : args.url) ?? "");
    return { kind: "open", url: normalizedHttpUrl(target) ?? target };
  }
  if (name === "browser_snapshot") return { kind: "read", screen: false };
  if (name === "browser_act" || name === "browser_run") return { kind: "act", screen: false };
  if (name === "computer_act") return { kind: "act", screen: true };
  if (name === "computer_observe" || (name === "attach_file" && args.screenshot === true))
    return { kind: "read", screen: true };
  return undefined;
}

/** A browser script that is more than plain page steps: it can reach any page, so it counts as a command. */
const isFreeScript = ({ name, args }: SignedInCall) =>
  name === "browser_run" && browserRunRequiresApproval(String(args.code ?? ""));

const runsCommand = (call: SignedInCall) =>
  call.hold !== undefined ||
  isFreeScript(call) ||
  (call.name === "schedule_create" && commandWatchFromTool(call.args.watch) !== undefined);

function storedAsk(args: Record<string, unknown>): Ask | undefined {
  const ask = args[SIGNED_IN] as Partial<Ask> | undefined;
  return ask && typeof ask === "object" && Array.isArray(ask.sites) ? (ask as Ask) : undefined;
}

function refuse(args: Record<string, unknown>, message: string): "deny" {
  dozoRefuseCall(args, message);
  return "deny";
}

export async function signedInGate<P extends Plan>(
  ctx: RunContext,
  call: SignedInCall,
  plan: P,
): Promise<P | "ask" | "deny"> {
  const { args, approved } = call;
  // Only this gate says what a card asked: one the model wrote itself counts for nothing.
  if (!approved) delete args[SIGNED_IN];
  if (plan === "deny" || !signedInSitesOn()) return plan;
  const touch = call.viaConnector ? undefined : touches(call);
  const command = !call.viaConnector && runsCommand(call);
  const profile = JSON.stringify(args)?.includes(PROFILE_FOLDER) ?? false;
  if (!touch && !command && !profile) return plan;

  const outside = await signedInRunFromOutside(ctx);
  const held = await signedInHere(ctx, outside);
  if (!held.length) return plan;
  if (profile)
    return refuse(args, "The browser's own data is not read, copied or sent. Use the page tools.");

  /** Asks about these sites, or takes the answer a replay brings. */
  const answer = async (allowed: SignedInAllowed, sites: string[]): Promise<P | "ask" | "deny"> => {
    if (!approved) {
      const ask: Ask = { allowed, sites, once: outside };
      args[SIGNED_IN] = ask;
      asks.set(args, ask);
      return "ask";
    }
    const given = storedAsk(args);
    if (given?.allowed !== allowed || !sites.every((site) => given.sites.includes(site)))
      return refuse(
        args,
        "The browser moved on since the user was asked. Look at it and try again.",
      );
    await allowSignedIn(ctx.deps.prisma, ctx.bot.id, askerOf(ctx, outside), allowed, sites);
    return plan;
  };

  if (command && (outside || isFreeScript(call) || (await isRunTainted(ctx)))) {
    const waiting = held.filter((site) => site.mine && !site.command).map(({ site }) => site);
    // A card that shows the command already asks the person signed in there.
    const shown = approved ? !storedAsk(args) : plan === "ask";
    if (waiting.length && !shown) {
      const planned = await answer("command", waiting);
      if (planned !== plan || !approved) return planned;
    }
  }
  // The handler refuses a call while a person holds the screen.
  if (!touch || isFreeScript(call) || ctx.computer.heldForTakeover) return plan;

  const free = (site: HeldSite) =>
    outside ? site.page : site.mine && (touch.kind !== "act" || site.page);
  const closed = held.filter((site) => !free(site));
  if (!closed.length) return plan;

  let on: HeldSite[];
  if (touch.kind === "open") {
    const site = siteAmong(touch.url, closed);
    on = site ? [site] : [];
  } else {
    const front = await signedInFront(ctx, closed);
    if (!front)
      return refuse(
        args,
        "The bot's browser could not be checked just now. Try again in a moment.",
      );
    if (!front.guards && touch.kind === "act" && !touch.screen)
      return refuse(
        args,
        "This computer has to restart before it can work in the browser. Ask the user to restart it.",
      );
    const at = siteAmong(front.url, closed);
    on = touch.screen ? closed.filter(({ site }) => front.shown.includes(site)) : at ? [at] : [];
  }
  if (!on.length) return plan;
  const names = on.map(({ site }) => site);
  const others = on.find((site) => !site.mine);
  if (others)
    return refuse(
      args,
      `Someone else is signed in to ${others.site} in this browser, and only they can have it used, from their own chat. Don't retry; tell the user.`,
    );
  // A payment or a saved login has a card of its own, which names the site and what it does there.
  const { purchase, cardUse, loginUse } = call.request ?? {};
  if (purchase || cardUse || loginUse) {
    passes.set(args, names);
    return plan;
  }
  return answer("page", names);
}

/** The card for a question of this gate, or nothing for any other call. */
export function signedInCard(
  effectId: string,
  toolName: string,
  args: Record<string, unknown>,
  secrets: string[],
): MessageBlock | undefined {
  const ask = asks.get(args);
  if (!ask) return undefined;
  const sites = ask.sites.join(", ");
  const doing =
    toolName === "browser_act" || toolName === "computer_act"
      ? JSON.stringify(args.actions)
      : toolName === "schedule_create"
        ? JSON.stringify(args.watch)
        : toolName === "write_file"
          ? `${String(args.path ?? "")}\n${String(args.content ?? "")}`
          : String(args.command ?? args.code ?? args.url ?? args.path ?? args.app ?? "");
  // Cut only where dozo-whole-approval.ts counts it, so the gate refuses a call that would be.
  const detail = dozoTruncate(redactSecrets(doing, secrets), 2000, sliceWellFormed);
  const does =
    ask.allowed === "command"
      ? `run commands while you're signed in to ${sites}`
      : `${ask.once ? "use" : "act on"} ${sites}, where you're signed in`;
  return {
    kind: "ask",
    approvalEffectId: effectId,
    text: `Let this bot ${does}${ask.once ? ", for a task you didn't start" : ""}?`,
    ...(detail ? { detail, detailFormat: "code" as const } : {}),
    status: "pending",
    actions: [
      { id: "allow", label: ask.once ? "Allow for this run" : "Allow in this chat" },
      { id: "deny", label: "Deny" },
    ],
  };
}

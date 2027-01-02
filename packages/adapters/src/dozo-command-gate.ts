import type { AutoReviewRequest } from "@rakazo/adapter-kit";
import type { DozoCommandComputer } from "@rakazo/core";
import {
  browserRunRequiresApproval,
  commandRuleCwd,
  matchCommandRules,
  readOnlyCwd,
  readOnlyPipeline,
  routineWriterIsOwner,
  runStartedFromOutside,
  toolAllowsStandingApproval,
} from "@rakazo/core";
import {
  organizationPolicyForSpace,
  readDozoCommandRules,
  readDozoHostedAsks,
  readRoutineWriter,
} from "@rakazo/db";
import { reviewArgsTooLong } from "./approvals/auto-review.js";
import { DEV_SANDBOX_TOOL } from "./computers/dev-sandboxes/dev-sandbox.tool-definition.js";
import { dozoBotAlwaysAsks } from "./dozo-bot-trust.js";
import { runCameByToken } from "./dozo-token-run.js";
import { routineTaskInstructions } from "./routines/routine-watch.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import { isRunTainted } from "./runs/assembly/run-context.js";
import { refusal } from "./runs/turn/tool-refusal.js";
import { commandWatchFromTool } from "./tools/schedule-tools.js";

/** The tool that runs a command on the bot's own computer. */
export const HOSTED_SHELL_TOOL = "shell";
/** Whether a call runs a command on the bot's computer or in one of its dev sandboxes. */
const runsHostedCommand = (name: string, args: Record<string, unknown>) =>
  name === HOSTED_SHELL_TOOL || (name === DEV_SANDBOX_TOOL && args.action === "exec");
/** The tool that runs a Python script against the page browser on the bot's computer. */
const BROWSER_SCRIPT_TOOL = "browser_run";
/** The tool whose command watch runs a command on the bot's computer later, unattended. */
const SCHEDULE_TOOL = "schedule_create";
/** The tools that work the bot's own screen: computer_act's actions, and launch_app's program. */
const SCREEN_TOOLS = new Set(["computer_act", "launch_app"]);
/**
 * The tool that writes a file on the bot's computer. What it writes can run later with no check of
 * its own: a login profile every command and screen look reads (they start `bash -lc`), a project's
 * scripts an allowed command runs, a git hook or config, a scheduled entry. Which files a program
 * reads is not knowable from the path, so every write is held like screen input (runInputHold).
 */
const FILE_WRITE_TOOL = "write_file";
/** computer_act's actions that only point, scroll or wait; any other one types or starts a program. */
const POINTER_ONLY_ACTIONS = new Set(["click", "move", "down", "up", "scroll", "wait"]);

/** For the run gate, which reads the fork gates from here (an anchored rule in run-tool-gate.ts). */
export { dozoBotAlwaysAsks };

/** Calls a block rule refused, so the refusal says why. */
const commandBlocks = new WeakSet<Record<string, unknown>>();
/** Why another fork gate refused a call (dozoRefuseCall). */
const refusalReasons = new WeakMap<Record<string, unknown>, string>();
/** Each call's rule match, read once for the hold and the gate. */
const hostedMatches = new WeakMap<
  Record<string, unknown>,
  Promise<ReturnType<typeof matchCommandRules>>
>();
/** Calls asked about one by one, so their card asks about the command alone. */
const commandAsks = new WeakSet<Record<string, unknown>>();

export const markCommandAsk = (args: Record<string, unknown>) => commandAsks.add(args);
export const commandAsked = (args: Record<string, unknown>) => commandAsks.has(args);

/**
 * What the rules of the run's member for this bot say about the call's command on this computer
 * (packages/core/src/dozo-command-rule-match.ts). In a group chat the rules are those of the member
 * whose run it is. A call a block rule refuses is remembered for its refusal. A bot that always
 * asks (dozo-bot-trust.ts) has no allow rule, nor does an organization that turned off permanent
 * approvals.
 */
export async function commandRuleMatch(
  ctx: RunContext,
  args: Record<string, unknown>,
  computer: DozoCommandComputer,
): Promise<ReturnType<typeof matchCommandRules>> {
  const rules = await readDozoCommandRules(ctx.deps.prisma, {
    userId: ctx.run.userId,
    botId: ctx.bot.id,
  });
  const match = matchCommandRules(rules, {
    command: String(args.command ?? ""),
    cwd: commandRuleCwd(args.cwd),
    computer,
  });
  if (match === "block") commandBlocks.add(args);
  else if (
    match &&
    ((await dozoBotAlwaysAsks(ctx)) ||
      !(await organizationPolicyForSpace(ctx.deps.prisma, ctx.run.spaceId)).allowPermanentApprovals)
  )
    return undefined;
  return match;
}

/**
 * Why a command on the bot's computer needs approval, before upstream plans it: nothing for a
 * command that only reads, that a block rule refuses (the gate refuses it), or that an allow rule
 * of the member covers; otherwise the gate counts it as consequential, as upstream counts a tool
 * that changes something. `review` lets the approval model pass it in Auto review (told when the
 * run took in outside content: dozoHostedReviewFacts); `person` asks a person in every mode but
 * Never ask: in a run outside text started (dozoRunStartedFromOutside), or when the member asked
 * for commands on the bot's computer to ask. In a run that took in outside content (isRunTainted:
 * a page, a file, a command's output, a resumed turn, or a run the owner did not start, their
 * routine included) only an exact allow rule covers a command, not a prefix rule. An always-allow
 * rule for the tool and Never ask pass it, as upstream passes any consequential tool. Input on the
 * bot's screen and a file written on its computer are held the same way, by runInputHold, and a
 * browser script (browser_run) as one or the other.
 */
export async function dozoHostedCommandHold(
  ctx: RunContext,
  name: string,
  args: Record<string, unknown>,
): Promise<"review" | "person" | undefined> {
  if (heldAsInput(name, args)) return runInputHold(ctx, args);
  if (name === BROWSER_SCRIPT_TOOL) {
    // A script that keeps to plain page steps is input like a page action's; any other runs code,
    // so it is held like a command, and no command rule names it.
    if (!browserRunRequiresApproval(String(args.code ?? ""))) return runInputHold(ctx, args);
    return (await dozoRunStartedFromOutside(ctx)) ||
      (await readDozoHostedAsks(ctx.deps.prisma, ctx.run.userId))
      ? "person"
      : "review";
  }
  if (!runsHostedCommand(name, args)) return undefined;
  if (readOnlyCwd(args.cwd) && readOnlyPipeline(String(args.command ?? ""))) return undefined;
  const match = await hostedMatch(ctx, args);
  if (match === "block" || match === "allow") return undefined;
  if (match === "allow_prefix" && !(await isRunTainted(ctx))) return undefined;
  if (
    (await dozoRunStartedFromOutside(ctx)) ||
    (await readDozoHostedAsks(ctx.deps.prisma, ctx.run.userId))
  )
    return "person";
  return "review";
}

/**
 * Whether a call types text, presses a key or starts a program on the bot's screen (computer_act's
 * type, key and focus actions, or launch_app): in a terminal there, any of them can run a command.
 * The server cannot tell which window has the focus, so it never asks whether one is a terminal.
 * An action of a kind it does not know counts as input. Clicks, drags, scrolls and waits do not.
 */
export function screenInputCall(name: string, args: Record<string, unknown>): boolean {
  if (!SCREEN_TOOLS.has(name)) return false;
  if (name !== "computer_act") return true;
  const actions: unknown[] = Array.isArray(args.actions) ? args.actions : [args.actions];
  return actions.some(
    (action) => !POINTER_ONLY_ACTIONS.has(String((action as { kind?: unknown } | null)?.kind)),
  );
}

/**
 * Whether a call is held like input on the bot's screen: screen input (screenInputCall), or a file
 * written on the bot's computer, which a later command or session can run.
 */
export function heldAsInput(name: string, args: Record<string, unknown>): boolean {
  return name === FILE_WRITE_TOOL || screenInputCall(name, args);
}

/**
 * Input on the bot's screen, and a file written on its computer, run as freely as before in the
 * member's own run until outside content comes in. A person is asked in a run outside text started
 * (dozoRunStartedFromOutside), and once the member asked for commands on the bot's computer to
 * ask; any other run that took in outside content (also one the owner did not start) has the
 * approval model judge it, as a command is. A call too long for the model to see whole (a large
 * file) asks a person, as upstream's checker would, without the call to it.
 */
async function runInputHold(
  ctx: RunContext,
  args: Record<string, unknown>,
): Promise<"review" | "person" | undefined> {
  if ((await dozoRunStartedFromOutside(ctx)) || (await dozoBotAlwaysAsks(ctx))) return "person";
  if (!(await isRunTainted(ctx))) return undefined;
  if (reviewArgsTooLong({ args } as AutoReviewRequest)) return "person";
  return (await readDozoHostedAsks(ctx.deps.prisma, ctx.run.userId)) ? "person" : "review";
}

/**
 * Whether text from someone other than the run's member started the run or reached it: a webhook
 * or email, a team chat's channel, a message sent with an access token, an outside message taken
 * in while it ran, or a routine runStartedFromOutside (dozo-lasting-write-approval.ts) counts as
 * outside: one a change trigger fired, whose prompt ends with what the watch read, or whose prompt
 * someone else last wrote. Two departures from that rule, so existing bots keep working: a routine
 * with no writer on record is taken as its owner's (it predates the record), and every other run
 * the owner did not start (another bot's message, a spawned bot, a ticket) goes to the approval
 * model, told its task is not the owner's words (dozoHostedReviewFacts), instead of a card.
 */
export async function dozoRunStartedFromOutside(ctx: RunContext): Promise<boolean> {
  const { run } = ctx;
  if (run.trigger === "webhook" || ctx.source.messagingChannelRun) return true;
  if ((await runCameByToken(ctx)) || (await ctx.trust.receivedOutsideMessage())) return true;
  if (run.trigger !== "routine") return false;
  return runStartedFromOutside(
    {
      trigger: run.trigger,
      ownerStartedRun: false,
      nonOwnerChatRun: false,
      watchFired: routineTaskInstructions(ctx.task.prompt) !== ctx.task.prompt,
      botOwnerRun: true,
      readHistory: false,
    },
    async () => {
      if (!run.routineId) return true;
      const writer = (await readRoutineWriter(ctx.deps.prisma, run.routineId))?.writer;
      return writer === undefined || routineWriterIsOwner(writer);
    },
  );
}

/**
 * What the approval model is told about a command on the bot's computer, input on its screen or a
 * file written there (heldAsInput): whether outside content came in, and whether the run's task
 * is someone else's text rather than the owner's words (a run the owner did not start, other than
 * their own routine or chat app).
 */
export async function dozoHostedReviewFacts(
  ctx: RunContext,
  name: string,
): Promise<{ outsideContent?: true; taskFromOutside?: true }> {
  if (
    name !== HOSTED_SHELL_TOOL &&
    name !== DEV_SANDBOX_TOOL &&
    name !== FILE_WRITE_TOOL &&
    name !== BROWSER_SCRIPT_TOOL &&
    !SCREEN_TOOLS.has(name)
  )
    return {};
  const { trigger } = ctx.run;
  const ownersTask = ctx.source.ownerStartedRun || trigger === "routine" || trigger === "messaging";
  return {
    ...((await isRunTainted(ctx)) ? { outsideContent: true as const } : {}),
    ...(ownersTask ? {} : { taskFromOutside: true as const }),
  };
}

/**
 * Whether the card for a call needs to offer Always allow: never for one held like input
 * (heldAsInput), a browser script or a dev sandbox's command, whose card is the tool's, not the
 * command's. Such a rule passes the tool for good in every run, outside content or not, so one tap
 * on a card must not set it; a tool rule set in Settings still applies.
 */
export function dozoHeldInputOnceOnly(
  name: string,
  args: Record<string, unknown>,
  hold: string | undefined,
): boolean {
  return (
    hold !== undefined &&
    (name === DEV_SANDBOX_TOOL || name === BROWSER_SCRIPT_TOOL || heldAsInput(name, args))
  );
}

/**
 * Whether the card for a call must not offer Always allow because no rule it saves would pass the
 * call: a batch with an entry that names no action (nothing to save) or with no action a rule may
 * allow, a command or request a routine repeats unattended, or a call held whatever the rules say.
 * Offering it there approves once and saves nothing, or a rule the gate ignores. So a waiting card
 * that offers it is one a rule for what it names passes (apps/api/src/dozo-rule-cards.ts).
 */
export function dozoAlwaysCannotPass(input: {
  batch: { actions: readonly string[]; complete: boolean } | undefined;
  unattendedWatch: boolean;
  ignoresAllowRules: boolean;
}): boolean {
  const { batch } = input;
  return (
    input.unattendedWatch ||
    input.ignoresAllowRules ||
    Boolean(batch && (!batch.complete || !batch.actions.some(toolAllowsStandingApproval)))
  );
}

function hostedMatch(ctx: RunContext, args: Record<string, unknown>) {
  const known = hostedMatches.get(args);
  if (known) return known;
  const match = commandRuleMatch(ctx, args, "hosted");
  hostedMatches.set(args, match);
  return match;
}

/**
 * Upstream's plan for a command on the bot's computer, held first by dozoHostedCommandHold, then
 * the member's command rules. A block rule refuses it in every mode. An exact allow rule lets it go
 * ahead where upstream asks only because outside text started the run, as an always-allow rule for
 * the tool would; a prefix rule passes it only in a run no outside content entered, and a rule
 * asking for the whole tool still asks.
 * A routine's command watch, which runs on the bot's computer later, is refused by a block rule
 * too; upstream asks about it in any other case. A run reached by a token's text is gated after
 * this (dozo-token-run.ts).
 */
export async function dozoHostedCommandGate<Plan extends string>(
  ctx: RunContext,
  name: string,
  args: Record<string, unknown>,
  resolved: { decision: string; source?: string },
  plan: Plan,
): Promise<Plan | "deny" | "allow"> {
  if (plan === "deny") return plan;
  if (name === SCHEDULE_TOOL) {
    const command = commandWatchFromTool(args.watch);
    if (command === undefined || (await commandRuleMatch(ctx, { command }, "hosted")) !== "block")
      return plan;
    commandBlocks.add(args);
    return "deny";
  }
  if (!runsHostedCommand(name, args)) return plan;
  const match = await hostedMatch(ctx, args);
  if (match === "block") return "deny";
  if (plan === "allow" || resolved.decision === "ask") return plan;
  // Upstream asks about more commands by default now, so a prefix rule passes them as before: only
  // where no outside content entered the run.
  if (match === "allow_prefix" && !(await isRunTainted(ctx))) return "allow";
  return match === "allow" ? "allow" : plan;
}

/** A fork gate refuses this call and says why; dozoBlockedRefusal answers with it. */
export function dozoRefuseCall(args: Record<string, unknown>, message: string): void {
  refusalReasons.set(args, message);
}

/** The refusal for a call a block rule or another fork gate refused, or nothing for any other call. */
export function dozoCommandBlockRefusal(args: Record<string, unknown>): string | undefined {
  return commandBlocks.has(args)
    ? "This command is blocked for this bot. Don't run it or anything that does the same; tell the user it's blocked."
    : refusalReasons.get(args);
}

/**
 * The answer for a call a block rule or another fork gate refused, after `audit` has recorded it, or nothing for any
 * other call or plan. The tool gate calls it where it would otherwise spell the same out.
 */
export async function dozoBlockedRefusal(
  plan: string,
  args: Record<string, unknown>,
  audit: () => Promise<unknown>,
): Promise<{ result: { error: string } } | undefined> {
  const message = plan === "deny" ? dozoCommandBlockRefusal(args) : undefined;
  if (message === undefined) return undefined;
  await audit();
  return { result: refusal("approval_denied", message) };
}

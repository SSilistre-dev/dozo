import type { MessageBlock } from "@rakazo/contracts";
import type { ApprovalMode } from "@rakazo/core";
import {
  literalCommandWords,
  readOnlyCwd,
  readOnlyPipeline,
  redactSecrets,
  sliceWellFormed,
} from "@rakazo/core";
import { buildApprovalAskBlock as buildUpstreamAskBlock } from "./approvals/approval-ask.js";
import { dozoTruncate } from "./dozo-approval-cut.js";
import { dozoBotTrustAsk } from "./dozo-bot-trust.js";
import { dozoChatAllowAsk } from "./dozo-chat-allow.js";
import {
  commandAsked,
  commandRuleMatch,
  HOSTED_SHELL_TOOL,
  markCommandAsk,
} from "./dozo-command-gate.js";
import { isPhoneTool, phoneCard, phoneGate } from "./dozo-phone.js";
import { copyDozoSendLimit, dozoSendLimitCard, dozoSendLimitHeld } from "./dozo-send-limit.js";
import { signedInCard } from "./dozo-signed-in-gate.js";
import { isUserBrowserTool, userBrowserAsk, userBrowserGate } from "./dozo-user-browser-gate.js";
import { userComputerCard } from "./dozo-user-computer.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import {
  userComputerGate as spaceComputerGate,
  USER_COMPUTER_SHELL_TOOL,
  USER_COMPUTER_TOOLS,
} from "./runs/tools/run-tools-user-computer.js";

export { isPhoneTool } from "./dozo-phone.js";
export { routesToUserBrowser } from "./dozo-user-browser-gate.js";

/**
 * The user's own computer, first for the Space (dozo-user-computer.ts), and then each command: a
 * block rule refuses it in every mode, also before the Space allows the computer. Once the Space
 * allows it, a command that only reads, or that the member allows this bot to run in that folder,
 * goes ahead; any other asks.
 * Never ask keeps the Space-wide approval alone.
 */
export async function userComputerGate(
  ctx: RunContext,
  blocked: boolean,
  name: string,
  args: Record<string, unknown>,
  mode: ApprovalMode,
  checkerConfigured = false,
): Promise<"deny" | "allow" | "ask" | "judge"> {
  // The user's phone has its own approval (dozo-phone.ts).
  if (isPhoneTool(name)) return phoneGate(ctx, blocked, name, args);
  // The page tools reach this gate only when they go to the user's own browser.
  if (isUserBrowserTool(name)) return userBrowserGate(ctx, blocked, name, args);
  const plan = await spaceComputerGate(ctx, blocked, name, args, mode, checkerConfigured);
  if (plan === "deny" || name !== USER_COMPUTER_SHELL_TOOL) return plan;
  const ruled = await commandRuleMatch(ctx, args, "user");
  if (ruled === "block") return "deny";
  if (plan !== "allow") return plan;
  if (mode === "never") return "allow";
  if (readOnlyCwd(args.cwd) && readOnlyPipeline(String(args.command ?? ""))) return "allow";
  if (ruled) return "allow";
  markCommandAsk(args);
  return "ask";
}

/**
 * What a card for the user's own computer is built from: upstream's copy of the call's arguments
 * (the computer named, nothing the call ignores), with the marks the fork gates put on the call.
 */
export function dozoCardArgs(
  args: Record<string, unknown>,
  shown: Record<string, unknown>,
): Record<string, unknown> {
  if (commandAsked(args)) markCommandAsk(shown);
  copyDozoSendLimit(args, shown);
  return shown;
}

/**
 * Upstream's card, except for the user's own computer (dozo-user-computer.ts), for a command asked
 * about on its own, and for every command on the bot's computer: Allow once, Deny, and Always allow
 * this command when the card shows the whole command as
 * it will be saved. A site its member is signed in to has its own question
 * (dozo-signed-in-gate.ts). A send held for the daily limit says so (dozo-send-limit.ts). Any other card
 * that offers Always allow also offers Allow in this chat (dozo-chat-allow.ts). A bot that always
 * asks offers neither (dozo-bot-trust.ts).
 */
export function buildApprovalAskBlock(
  ...input: Parameters<typeof buildUpstreamAskBlock>
): MessageBlock {
  const [effectId, toolName, args, secrets, options] = input;
  if (isPhoneTool(toolName)) return phoneCard(effectId, toolName, args, secrets);
  const browserAsk = userBrowserAsk(args);
  // A browser call held for the daily limit has the limit card: the browser asked nothing else.
  if (browserAsk && !dozoSendLimitHeld(args))
    return userBrowserCard(effectId, toolName, args, secrets, browserAsk);
  const signedIn = dozoSendLimitHeld(args)
    ? undefined
    : signedInCard(effectId, toolName, args, secrets);
  if (signedIn) return signedIn;
  const hosted = toolName === HOSTED_SHELL_TOOL;
  const limited = dozoSendLimitCard(args, options);
  const block: MessageBlock = hosted
    ? // Written as a command for the user's own computer is, under its own question.
      {
        ...userComputerCard(
          effectId,
          USER_COMPUTER_SHELL_TOOL,
          { command: args.command, cwd: args.cwd },
          secrets,
          false,
        ),
        text: "Run on the bot's computer?",
      }
    : USER_COMPUTER_TOOLS.has(toolName)
      ? userComputerCard(effectId, toolName, args, secrets, limited?.onceOnly === true)
      : buildUpstreamAskBlock(effectId, toolName, args, secrets, limited);
  if (
    block.kind !== "ask" ||
    !(hosted || (toolName === USER_COMPUTER_SHELL_TOOL && commandAsked(args)))
  )
    return dozoBotTrustAsk(dozoChatAllowAsk(block, options), options);
  const command = String(args.command ?? "");
  // As the card writes it, so a redacted or shortened command is never saved unseen.
  const cwd = typeof args.cwd === "string" ? args.cwd.trim() : "";
  const shown = block.detail === `${cwd ? `cd ${cwd}\n` : ""}${command}`;
  const actions = [
    { id: "allow", label: "Allow once" },
    ...(shown && !options?.onceOnly && literalCommandWords(command)
      ? [{ id: "always", label: "Always allow this command" }]
      : []),
    { id: "deny", label: "Deny" },
  ];
  return dozoBotTrustAsk({ ...block, actions }, options);
}

/**
 * The card for the bot's own browser on the user's computer: its first use in a thread, or the
 * first time it opens, reads or acts on a site there, named by its registrable domain. The detail
 * shows the address or the steps.
 */
function userBrowserCard(
  effectId: string,
  toolName: string,
  args: Record<string, unknown>,
  secrets: Parameters<typeof buildUpstreamAskBlock>[3],
  ask: NonNullable<ReturnType<typeof userBrowserAsk>>,
): MessageBlock {
  // What it would do: the address it opens, or the steps it takes (text it types included).
  const doing =
    toolName === "browser_navigate"
      ? String(args.url)
      : toolName === "browser_act"
        ? JSON.stringify(args.actions)
        : "";
  // Cut only where dozo-whole-approval.ts counts it, so the gate refuses a call that would be.
  const detail = dozoTruncate(redactSecrets(doing, secrets), 2000, sliceWellFormed);
  // What the page tool would do on the site, as its card says it.
  // What the call would do on the site, as its card says it; the first card names it too.
  const place = ask.site || "this page";
  const does =
    ask.verb === "signin"
      ? `have you sign in to ${place}`
      : `${ask.verb === "act" ? "act on" : ask.verb} ${place}`;
  return {
    kind: "ask",
    approvalEffectId: effectId,
    text: ask.browser
      ? `Let this bot use its own browser on your computer${ask.site ? ` and ${does}` : ""}?`
      : `Let this bot ${does} in its browser?`,
    ...(detail ? { detail, detailFormat: "code" as const } : {}),
    status: "pending",
    actions: [
      { id: "allow", label: "Allow" },
      { id: "deny", label: "Deny" },
    ],
  };
}

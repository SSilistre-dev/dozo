import type { MessageBlock } from "@rakazo/contracts";
import type { ApprovalMode } from "@rakazo/core";
import { CARD_TITLE_ESCAPED_CHARACTERS, redactSecrets, sliceWellFormed } from "@rakazo/core";
import { organizationPolicyForSpace } from "@rakazo/db";
import { MAX_APPROVAL_DETAIL_LENGTH } from "./approvals/approval-ask.js";
import {
  USER_COMPUTER_SCREEN_TOOLS,
  USER_COMPUTER_SHELL_TOOL,
  userComputerAppName,
} from "./computers/host/user-computer-tools.js";
import { dozoTruncate } from "./dozo-approval-cut.js";
import type { RunContext } from "./runs/assembly/run-context.js";

/**
 * The Space-wide approval of the user's own computer and the card that asks for it. Upstream
 * dropped both for its ordinary approvals; Dozo keeps them together, since what the gate reads as
 * the Space's consent is an answer to this card, whose button says so. Each command is asked about
 * on top of it (dozo-user-computer-gate.ts).
 */

/**
 * The user's own computer asks a person first in Ask and Auto, whatever the rules allow, until they
 * choose "Allow in this space", which counts only while the organization allows permanent
 * approvals; Never ask runs it, since pairing was consent, and a block refuses it. Routine runs
 * are unattended and never reuse an earlier space-level chat approval: in Auto mode with a
 * reviewer configured they go through the AI approval model ("judge") against the owner's prompt,
 * and in Ask mode or when no reviewer is configured they ask the owner.
 */
export async function userComputerGate(
  ctx: RunContext,
  blocked: boolean,
  name: string,
  args: Record<string, unknown>,
  mode: ApprovalMode,
  checkerConfigured = false,
): Promise<"deny" | "allow" | "ask" | "judge"> {
  if (blocked) return "deny";
  // Pairing the desktop was the owner's consent; Never ask does not ask again.
  if (mode === "never") return "allow";
  if (ctx.run.trigger === "routine") {
    return mode === "auto" && checkerConfigured ? "judge" : "ask";
  }
  const { deps, run } = ctx;
  const pairedSince = await deps.userDevices?.pairedSince(run.userId);
  if (!pairedSince) return "ask";
  if (!(await organizationPolicyForSpace(deps.prisma, run.spaceId)).allowPermanentApprovals)
    return "ask";
  if (!USER_COMPUTER_SCREEN_TOOLS.has(name)) {
    const where = computerApprovalWhere(run, pairedSince);
    const allowed = await deps.prisma.externalEffect.findFirst({
      where: { ...where, kind: USER_COMPUTER_SHELL_TOOL },
      select: { id: true },
    });
    return allowed ? "allow" : "ask";
  }
  const app = userComputerAppName(args.app).toLowerCase();
  if (!app) return "ask";
  return (await screenApprovalId(deps.prisma, run, pairedSince, app)) ? "allow" : "ask";
}

function computerApprovalWhere(run: { userId: string; spaceId: string }, pairedSince: Date) {
  return {
    spaceId: run.spaceId,
    status: { in: ["approved", "executing", "completed", "uncertain"] },
    createdAt: { gte: pairedSince },
    run: { userId: run.userId },
  };
}

async function screenApprovalId(
  prisma: RunContext["deps"]["prisma"],
  run: { userId: string; spaceId: string },
  pairedSince: Date,
  app: string,
): Promise<string | undefined> {
  const where = computerApprovalWhere(run, pairedSince);
  // Every screen action records an effect, so page through them rather than cap the search.
  let cursor: string | undefined;
  for (;;) {
    const page = await prisma.externalEffect.findMany({
      where: {
        ...where,
        kind: { in: [...USER_COMPUTER_SCREEN_TOOLS] },
      },
      select: { id: true, request: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: SCREEN_APPROVAL_PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const match = page.find(
      (effect) =>
        userComputerAppName((effect.request as { app?: unknown } | null)?.app).toLowerCase() ===
        app,
    );
    if (match || page.length < SCREEN_APPROVAL_PAGE) return match?.id;
    cursor = page.at(-1)!.id;
  }
}

const SCREEN_APPROVAL_PAGE = 200;

/** The card for a call on the user's own computer: a command, or the app a screen tool works. */
export function userComputerCard(
  effectId: string,
  toolName: string,
  args: Record<string, unknown>,
  secrets: string[],
  onceOnly: boolean,
): Extract<MessageBlock, { kind: "ask" }> {
  // Upstream names the chosen computer when the owner has several, or leaves its id when it has no
  // name of its own (userComputerCardArgs).
  const { app: _app, actions, command, cwd, computer: named, computerId, ...others } = args;
  const computer = named
    ? escapeTitle(redactSecrets(String(named), secrets))
    : computerId
      ? `computer ${escapeTitle(redactSecrets(String(computerId), secrets))}`
      : "your computer";
  // Anything else the call takes is part of what Allow approves.
  const rest = Object.entries(others).map(
    ([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`,
  );
  if (USER_COMPUTER_SCREEN_TOOLS.has(toolName)) {
    const app = escapeTitle(userComputerAppName(args.app));
    const steps = [...(Array.isArray(actions) ? actions.map(screenActionLine) : []), ...rest];
    return {
      kind: "ask",
      approvalEffectId: effectId,
      text: `Use ${app || "an app"} on ${computer}?`,
      ...(steps.length
        ? {
            detail: dozoTruncate(
              redactSecrets(steps.join("\n"), secrets),
              MAX_APPROVAL_DETAIL_LENGTH,
              sliceWellFormed,
            ),
            detailFormat: "code" as const,
          }
        : {}),
      status: "pending",
      actions: [
        { id: "allow", label: onceOnly ? "Allow once" : "Allow in this space" },
        { id: "deny", label: "Deny" },
      ],
    };
  }
  const folder = typeof cwd === "string" && cwd.trim() ? `cd ${cwd.trim()}\n` : "";
  return {
    kind: "ask",
    approvalEffectId: effectId,
    text: `Run on ${computer}?`,
    detail: dozoTruncate(
      redactSecrets([`${folder}${String(command ?? "")}`, ...rest].join("\n"), secrets),
      MAX_APPROVAL_DETAIL_LENGTH,
      sliceWellFormed,
    ),
    detailFormat: "code",
    status: "pending",
    actions: [
      { id: "allow", label: onceOnly ? "Allow once" : "Allow in this space" },
      { id: "deny", label: "Deny" },
    ],
  };
}

const escapeTitle = (text: string) =>
  text.replace(new RegExp(CARD_TITLE_ESCAPED_CHARACTERS, "g"), "\\$&");

function screenActionLine(value: unknown): string {
  const action = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const at =
    action.element !== undefined
      ? ` [${String(action.element)}]`
      : action.x !== undefined
        ? ` ${String(action.x)},${String(action.y)}`
        : "";
  switch (action.kind) {
    case "type":
      return `type ${JSON.stringify(String(action.text ?? ""))}${at}`;
    case "set":
      return `set${at} to ${JSON.stringify(String(action.value ?? ""))}`;
    case "key":
      return `key ${[...(Array.isArray(action.modifiers) ? action.modifiers : []), action.key].join("+")}`;
    case "scroll":
      return `scroll ${String(action.direction ?? "")}${at}`;
    case "menu":
      return `menu ${(Array.isArray(action.path) ? action.path : []).join(" > ")}`;
    case "wait":
      return `wait ${String(action.ms ?? 0)}ms`;
    default:
      return `${String(action.kind ?? "action")}${at}`;
  }
}

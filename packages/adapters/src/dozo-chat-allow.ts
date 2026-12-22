import type { MessageBlock } from "@rakazo/contracts";
import type { ActionApprovalRule } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { listDozoChatAllows, organizationPolicyForSpace } from "@rakazo/db";

/**
 * The answer on an approval card that allows what its Always allow would, for the rest of this
 * chat only, and only for the run's member (checked where answers are saved: anchored rules in
 * packages/db/src/threads/thread-ask.ts, which also save it in packages/db/src/dozo-chat-allows.ts).
 */
export const CHAT_ALLOW = "allow_chat";

/** Rules that stand for an Allow in this chat, told apart from saved rules by identity. */
const chatRules = new WeakSet<ActionApprovalRule>();

/**
 * The run's saved rules, plus what its member allowed in this chat as allow rules, so every guard
 * the gate holds for an allow rule holds for them too: a block still refuses, an ask rule still asks,
 * and a call that ignores allow rules still asks. Only in a run of the member's own words in a chat;
 * a routine's run, another bot's or a webhook's, a helper's and any run outside a chat read the
 * saved rules alone, and so does one of an organization that turned off permanent approvals.
 */
export async function withDozoChatAllows(
  db: Pick<PrismaClient, "$queryRaw" | "space">,
  input: {
    run: { userId: string; spaceId: string; threadId?: string; trigger: string };
    ownerStartedRun: boolean;
  },
  rules: ActionApprovalRule[],
): Promise<ActionApprovalRule[]> {
  const { run } = input;
  if (!run.threadId || !input.ownerStartedRun || run.trigger === "routine") return rules;
  const allows = await listDozoChatAllows(db, { threadId: run.threadId, userId: run.userId });
  if (
    !allows.length ||
    !(await organizationPolicyForSpace(db, run.spaceId)).allowPermanentApprovals
  )
    return rules;
  const added = allows.map(({ matchKind, matchValue }) => {
    const rule: ActionApprovalRule = { effect: "always_allow", matchKind, matchValue };
    chatRules.add(rule);
    return rule;
  });
  return [...rules, ...added];
}

/**
 * The rules the member saved, without an Allow in this chat: where a rule counts beyond the gate's
 * own decision (the bot owner's Allow lifting a hold, a routine's sites for its later runs), only a
 * saved one does.
 */
export function savedApprovalRules(rules: ActionApprovalRule[]): ActionApprovalRule[] {
  return rules.filter((rule) => !chatRules.has(rule));
}

/**
 * What the gate adds to upstream's card options (an anchored rule in run-tool-gate.ts), carried
 * through upstream's type: the call is held as a lasting write, which only the bot owner's saved
 * Allow lifts (ownerAllowsTool), so an Allow in this chat would never take effect.
 */
type DozoChatAllowCard = { dozoNoChatAllow?: boolean };

/**
 * Allow in this chat, just before Always allow, on a card that offers Always allow; any other card
 * is as built. A command's card is built apart and never reaches here. A card about an email's
 * recipients is left too: its lasting answer allows them for the bot, not the tool, and the gate
 * asks about an unapproved recipient whatever rule passes the tool.
 */
export function dozoChatAllowAsk(block: MessageBlock, card?: object): MessageBlock {
  if (block.kind !== "ask" || !block.actions || block.emailRecipients) return block;
  if ((card as DozoChatAllowCard | undefined)?.dozoNoChatAllow) return block;
  const at = block.actions.findIndex((action) => action.id === "always");
  if (at < 0) return block;
  return {
    ...block,
    actions: [
      ...block.actions.slice(0, at),
      { id: CHAT_ALLOW, label: "Allow in this chat" },
      ...block.actions.slice(at),
    ],
  };
}

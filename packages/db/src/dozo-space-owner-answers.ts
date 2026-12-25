import { isOwnerRole } from "./billing/billing.js";
import type { Prisma } from "./database/client.js";

/** What an owner may answer on another member's approval card; the chat's snapshot sends it. */
export const OTHERS_CARD_ANSWERS: readonly string[] = ["allow", "deny"];

/**
 * Who answers a card besides its run's member: the Space's owner and the owner of the run's bot,
 * and only an approval card, with Allow once or Deny (anchored rules in threads/thread-ask.ts). A
 * question, a secret, Always allow, Allow for this run and an edit of what the bot wrote stay the
 * run's member's: an answer resumes the run with that member's accounts, so the owner may let an
 * action go ahead or stop it, never change it or let it go ahead again. A saved card's use or a
 * payment the owner only denies (dozoOthersAllowRefused, once the card's effect is read).
 */
export async function dozoAnswersFor(
  tx: Prisma.TransactionClient,
  input: { spaceId: string; answeredByUserId: string; answer: string },
  run: { userId: string; botId: string },
  approvalAsk: boolean,
): Promise<boolean> {
  if (run.userId === input.answeredByUserId) return true;
  if (!approvalAsk) return false;
  // A draft card's answer is the draft itself (outgoing-draft.ts), checked unchanged below.
  if (!OTHERS_CARD_ANSWERS.includes(input.answer) && !input.answer.startsWith("{")) return false;
  const ownsBot = await tx.bot.count({
    where: { id: run.botId, spaceId: input.spaceId, userId: input.answeredByUserId },
  });
  if (ownsBot > 0) return true;
  // spaces/space-members.ts's isSpaceOwner, which this file cannot import: that module reaches
  // threads/thread-ask.ts, which imports this one.
  const member = await tx.spaceMember.findUnique({
    where: { spaceId_userId: { spaceId: input.spaceId, userId: input.answeredByUserId } },
    select: { role: true },
  });
  return Boolean(member && isOwnerRole(member.role));
}

/** Tools whose every call spends the member's money. */
const PAYING_KINDS: ReadonlySet<string> = new Set(["paid_request", "request_purchase"]);
/** Page tools whose call may carry a saved card or a purchase in its request. */
const PAGE_KINDS: ReadonlySet<string> = new Set(["browser_act", "computer_act"]);

/**
 * An approval only its run's member may allow: the use of a saved card, or a payment. The owner
 * only denies it. Read from the stored request, never the card's words; a page tool's request that
 * cannot be read counts as one, so the owner stays on Deny.
 */
export function dozoMemberAllowsOnly(effect: { kind: string; request: unknown }): boolean {
  if (PAYING_KINDS.has(effect.kind)) return true;
  const request = effect.request;
  if (!request || typeof request !== "object" || Array.isArray(request))
    return PAGE_KINDS.has(effect.kind);
  const { cardApproval, purchaseApproval } = request as Record<string, unknown>;
  return cardApproval != null || purchaseApproval != null;
}

/** Whether `answer` on this card is refused: another person's anything but Deny on a card or payment. */
export function dozoOthersAllowRefused(
  run: { userId: string },
  answeredByUserId: string,
  answer: string,
  effect: { kind: string; request: unknown },
): boolean {
  return run.userId !== answeredByUserId && answer !== "deny" && dozoMemberAllowsOnly(effect);
}

/** The draft the owner let go ahead is the one the bot wrote, word for word. */
export function dozoSameDraft(edited: { values: unknown }, written: { values: unknown }) {
  return JSON.stringify(edited.values) === JSON.stringify(written.values);
}

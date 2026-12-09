import { isOwnerRole } from "./billing/billing.js";
import type { Prisma } from "./database/client.js";

/** What an owner may answer on another member's approval card; the chat's snapshot sends it. */
export const OTHERS_CARD_ANSWERS: readonly string[] = ["allow", "deny"];

/**
 * Who answers a card besides its run's member: the Space's owner and the owner of the run's bot,
 * and only an approval card, with Allow once or Deny (anchored rules in threads/thread-ask.ts). A
 * question, a secret, Always allow, Allow for this run and an edit of what the bot wrote stay the
 * run's member's: an answer resumes the run with that member's accounts, so the owner may let an
 * action go ahead or stop it, never change it or let it go ahead again.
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

/** The draft the owner let go ahead is the one the bot wrote, word for word. */
export function dozoSameDraft(edited: { values: unknown }, written: { values: unknown }) {
  return JSON.stringify(edited.values) === JSON.stringify(written.values);
}

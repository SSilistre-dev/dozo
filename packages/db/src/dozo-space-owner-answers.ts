import type { Prisma } from "./database/client.js";
import { isSpaceOwner } from "./spaces/space-members.js";

/**
 * Who answers a card besides its run's member: the Space's owner, and only an approval card, with
 * Allow once or Deny (anchored rules in threads/thread-ask.ts). A question, a secret, Always allow,
 * Allow for this run and an edit of what the bot wrote stay the run's member's: an answer resumes
 * the run with that member's accounts, so the owner may let an action go ahead or stop it, never
 * change it or let it go ahead again.
 */
/** What the Space's owner may answer on another member's approval card; the snapshot sends it. */
export const OTHERS_CARD_ANSWERS: readonly string[] = ["allow", "deny"];

export async function dozoAnswersFor(
  tx: Prisma.TransactionClient,
  input: { spaceId: string; answeredByUserId: string; answer: string },
  runUserId: string,
  approvalAsk: boolean,
): Promise<boolean> {
  if (runUserId === input.answeredByUserId) return true;
  if (!approvalAsk) return false;
  // A draft card's answer is the draft itself (outgoing-draft.ts), checked unchanged below.
  if (!OTHERS_CARD_ANSWERS.includes(input.answer) && !input.answer.startsWith("{")) return false;
  return isSpaceOwner(tx, { spaceId: input.spaceId, userId: input.answeredByUserId });
}

/** The draft the owner let go ahead is the one the bot wrote, word for word. */
export function dozoSameDraft(edited: { values: unknown }, written: { values: unknown }) {
  return JSON.stringify(edited.values) === JSON.stringify(written.values);
}

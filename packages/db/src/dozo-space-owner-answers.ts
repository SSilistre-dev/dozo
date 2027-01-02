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
  // A static import would lead back here through events.ts and thread-ask.ts.
  const { isSpaceOwner } = await import("./spaces/space-members.js");
  return isSpaceOwner(tx, { spaceId: input.spaceId, userId: input.answeredByUserId });
}

/** Tools whose every call spends the member's money. */
const PAYING_KINDS: readonly string[] = ["paid_request", "request_purchase"];
/** Page tools whose call may carry a saved card or a purchase in its request. */
const PAGE_KINDS: readonly string[] = ["browser_act", "computer_act"];

/**
 * An approval only its run's member may allow, and why: `payment` when it pays or types a saved
 * card, `action` when it uses a site that member is signed in to or its page request cannot be read
 * (the owner stays on Deny). Read from the
 * stored request, never the card's words. False for any other card. The owner only denies one.
 */
export function dozoMemberAllowsOnly(effect: {
  kind: string;
  request: unknown;
}): "payment" | "action" | false {
  if (PAYING_KINDS.includes(effect.kind)) return "payment";
  const request = effect.request;
  if (!request || typeof request !== "object" || Array.isArray(request))
    return PAGE_KINDS.includes(effect.kind) && "action";
  // signedInUse: what the card asked about the member's own sign-in (dozo-signed-in-gate.ts).
  const { cardApproval, purchaseApproval, signedInUse } = request as Record<string, unknown>;
  // A saved card is typed only into a checkout ("Pay with <card> on <site>?").
  if (cardApproval != null || purchaseApproval != null) return "payment";
  return signedInUse != null && "action";
}

/** Check the decoded decision too. A submitted draft can carry an Always allow request. */
export function dozoOthersAllowRefused(
  run: { userId: string },
  answeredByUserId: string,
  answer: string,
  effect: { kind: string; request: unknown },
): boolean {
  if (run.userId === answeredByUserId || answer === "deny") return false;
  return answer !== "allow" || dozoMemberAllowsOnly(effect) !== false;
}

/** The draft the owner let go ahead is the one the bot wrote, word for word. */
export function dozoSameDraft(edited: { values: unknown }, written: { values: unknown }) {
  return JSON.stringify(edited.values) === JSON.stringify(written.values);
}

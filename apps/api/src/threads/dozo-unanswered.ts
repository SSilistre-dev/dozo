import type { CardAnswer, MessageBlock } from "@rakazo/contracts";
import { ClientError, isSecretAskBlock } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { pendingAskIn, storedMessageBlocks } from "@rakazo/db";

type Ask = Extract<MessageBlock, { kind: "ask" }>;

class DozoPromptClosedError extends ClientError {
  constructor() {
    super("CONFLICT", "This prompt is no longer awaiting an answer");
  }
}

/** A card still waits, but not on this answer from this person. */
class DozoAnswerRefusedError extends ClientError {
  constructor() {
    super("FORBIDDEN", "You can't answer this card that way.");
  }
}

/**
 * Why a card took no answer, decided in this order: the answer does not fit the card (an action it
 * does not have, a turn-down or login fields it does not take, or a draft that is not one), so a
 * bad request; the card still waits, so the server refused this answer from this person, as Always
 * allow on another member's card (dozo-space-owner-answers.ts); or it no longer waits (answered
 * first, or its run moved on). Answering several cards at once counts these apart.
 * Read only after the answer failed, in the caller's Space and chat.
 * Reached through the answer route (brand.json).
 */
export async function dozoUnanswered(
  prisma: Pick<PrismaClient, "run" | "message">,
  spaceId: string,
  threadId: string,
  card: Pick<
    CardAnswer,
    "runId" | "messageId" | "answer" | "dismiss" | "fields" | "username" | "remember"
  >,
): Promise<Error> {
  const closed = new DozoPromptClosedError();
  const message = await prisma.message.findFirst({
    where: { id: card.messageId, threadId, runId: card.runId, role: "bot" },
  });
  if (!message) return closed;
  const pending = pendingAskIn(message)?.ask;
  const ask =
    pending ?? storedMessageBlocks(message).findLast((block): block is Ask => block.kind === "ask");
  if (!ask) return closed;
  if (malformed(ask, card))
    return new ClientError("BAD_REQUEST", "That answer doesn't fit this card.");
  const waiting = await prisma.run.count({
    where: { id: card.runId, spaceId, status: "waiting_input" },
  });
  return waiting && pending ? new DozoAnswerRefusedError() : closed;
}

function malformed(ask: Ask, card: Parameters<typeof dozoUnanswered>[3]): boolean {
  if (card.dismiss) return !isSecretAskBlock(ask);
  const loginCard = isSecretAskBlock(ask) && ask.credential?.auth.type === "login";
  if (!loginCard && (card.fields || card.username || card.remember === false)) return true;
  if (!ask.approvalEffectId || ask.actions?.some((action) => action.id === card.answer))
    return false;
  // An edit of a draft or instructions is held here only to being a JSON object: the answer's own
  // check reads its contents, and an edit it turns down reads as refused.
  return !(
    (ask.outgoingDraft || ask.instructionUpdate) &&
    typeof card.answer === "string" &&
    jsonObject(card.answer)
  );
}

function jsonObject(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

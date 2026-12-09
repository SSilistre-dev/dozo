import { ORPCError } from "@orpc/server";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { pendingAskIn } from "@rakazo/db";

/** A card still waits, but not on this answer from this person. */
export class DozoAnswerRefusedError extends ClientError {
  constructor() {
    super("FORBIDDEN", "You can't answer this card that way.");
  }
}

/**
 * Why a card took no answer: it no longer waits (answered first, or its run moved on), or it still
 * waits and the server refused this answer from this person, as Always allow on another member's
 * card (dozo-space-owner-answers.ts). Answering several cards at once counts the two apart.
 * Read only after the answer failed, in the caller's Space and chat.
 * Reached through the answer route (brand.json).
 */
export async function dozoUnanswered(
  prisma: Pick<PrismaClient, "run" | "message">,
  spaceId: string,
  threadId: string,
  card: { runId: string; messageId: string },
): Promise<Error> {
  const waiting = await prisma.run.count({
    where: { id: card.runId, spaceId, status: "waiting_input" },
  });
  const message = waiting
    ? await prisma.message.findFirst({
        where: { id: card.messageId, threadId, runId: card.runId, role: "bot" },
      })
    : null;
  return message && pendingAskIn(message)
    ? new DozoAnswerRefusedError()
    : new ORPCError("CONFLICT", { message: "This prompt is no longer awaiting an answer" });
}

import type { MessageBlock } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { isPartialReplyClientNonce, readMessageBlocks } from "@rakazo/db";
import type { LearningTranscriptLine } from "./dozo-learning-review.prompt.js";
import type { LearningTurn } from "./dozo-learning-store.js";
import { redactBlocks } from "./runs/assembly/run-messages.js";
import { messageBlocksText } from "./runs/assembly/run-replies.prompt.js";
import { isUserProgressClientNonce } from "./runs/lifecycle/user-progress.js";

// The conversation a review reads: the owner's turns and the bot's replies, cleaned of secrets
// (see dozo-learning-review.ts).

/** What one review reads of the conversation, newest kept. */
const TRANSCRIPT_MAX_CHARS = 16_000;
/** An owner message longer than this is likely pasted text, not the owner's own words: left out. */
export const LEARNING_OWNER_MESSAGE_MAX_CHARS = 2_000;

/** A card that asked for a secret or a code is left out with its message. */
const asksSecret = (blocks: MessageBlock[]) =>
  blocks.some(
    (block) => block.kind === "ask" && (block.input === "secret" || Boolean(block.oneTimeCode)),
  );

/**
 * A message's text with every saved value hidden as a run hides it. A message whose blocks cannot
 * all be read is left out: a missing block could have been the one that made it private.
 */
function textOf(message: { id: string; blocks: unknown }, secrets: string[]): string {
  const { blocks, intact } = readMessageBlocks(message);
  if (!intact || asksSecret(blocks)) return "";
  return messageBlocksText(redactBlocks(blocks, secrets)).trim();
}

/**
 * Each turn as the review reads it: the owner's own words, and for a turn whose reply is
 * readable (botReplyReadable), the bot's final reply. A turn whose message is too long to be
 * the owner's own words is left out whole. Oldest first, newest kept within the cap.
 */
export async function learningTranscript(
  prisma: Pick<PrismaClient, "message">,
  owner: string,
  turns: LearningTurn[],
  secrets: string[],
): Promise<LearningTranscriptLine[][]> {
  const [sources, replies] = await Promise.all([
    prisma.message.findMany({
      where: {
        id: { in: turns.map((turn) => turn.messageId) },
        role: "user",
        OR: [{ authorUserId: owner }, { authorUserId: null }],
      },
      select: { id: true, blocks: true },
    }),
    prisma.message.findMany({
      where: {
        runId: {
          in: turns.filter((turn) => turn.botReplyReadable === true).map((turn) => turn.runId),
        },
        role: "bot",
      },
      orderBy: { seq: "asc" },
      select: { id: true, runId: true, blocks: true, clientNonce: true },
    }),
  ]);
  const said = new Map(sources.map((message) => [message.id, textOf(message, secrets)]));
  const finalReply = new Map<string, string>();
  for (const reply of replies) {
    if (isPartialReplyClientNonce(reply.clientNonce)) continue;
    if (isUserProgressClientNonce(reply.clientNonce)) continue;
    const text = textOf(reply, secrets);
    if (reply.runId && text) finalReply.set(reply.runId, text);
  }
  const kept: LearningTranscriptLine[][] = [];
  let used = 0;
  for (const turn of [...turns].reverse()) {
    const owned = said.get(turn.messageId);
    if (!owned || owned.length > LEARNING_OWNER_MESSAGE_MAX_CHARS) continue;
    const lines: LearningTranscriptLine[] = [{ speaker: "owner", text: owned }];
    // Only a readable turn's replies were read.
    const reply = finalReply.get(turn.runId);
    if (reply) lines.push({ speaker: "bot", text: reply });
    const size = lines.reduce((sum, line) => sum + line.text.length, 0);
    if (used + size > TRANSCRIPT_MAX_CHARS) {
      if (!kept.length) kept.push([lines[0]!]);
      break;
    }
    used += size;
    kept.push(lines);
  }
  return kept.reverse();
}

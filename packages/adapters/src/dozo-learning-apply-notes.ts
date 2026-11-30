// How a review reaches the bot's notes: reading them, the signal after a change, and settling a
// write by whether its revision landed.
import { randomUUID } from "node:crypto";
import type { AdapterContext, MemoryStore } from "@rakazo/adapter-kit";
import { MEMORY_REVISION_CONFLICT_ERROR } from "@rakazo/adapter-kit";
import { MEMORY_INDEX_PATH } from "@rakazo/contracts";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { pendingLearningWrites, settleLearningWrite } from "./dozo-learning-store.js";

export type DozoLearningMemory = Pick<MemoryStore, "read" | "commit">;
export type Bot = { id: string; spaceId: string };
export type Db = PrismaClient;

export type LearningEvents = Pick<ThreadEvents, "publishRosterChange">;

/**
 * After the bot's notes and its list of learned changes changed: a signal without content on the
 * owner's own topic (only they see the list), on which their open memory panel and learned list
 * read again.
 */
export async function learningChanged(events: LearningEvents | undefined, ownerId: string) {
  await events?.publishRosterChange?.({ userIds: [ownerId] });
}

export const MEMORY_SAVE_ATTEMPTS = 3;
/**
 * A write of the notes is over well within this: one pending longer was cut short, and is settled
 * by whether its revision exists.
 */
export const LEARNING_WRITE_SETTLE_MS = 5 * 60_000;

export const overtaken = (error: unknown) =>
  error instanceof Error && error.message === MEMORY_REVISION_CONFLICT_ERROR;

export const newWriteTag = () => `dozo-learning:${randomUUID()}`;

export async function readNotes(
  memory: DozoLearningMemory,
  botId: string,
  context: AdapterContext,
) {
  const path = MEMORY_INDEX_PATH;
  const [existing] = (await memory.read({ scope: "bot", botId, path }, context)).documents;
  return { content: existing?.content ?? "", revision: existing?.revision ?? 0 };
}

/**
 * Whether the write tagged `tag` reached the bot's notes: the revision it made carries the tag.
 * Read from the Markdown store's history, the store bot notes live in.
 */
export async function learningWriteLanded(
  prisma: Pick<Db, "memoryRevision">,
  bot: Bot,
  tag: string,
): Promise<boolean> {
  const revision = await prisma.memoryRevision.findFirst({
    where: {
      sourceRunId: tag,
      document: { spaceId: bot.spaceId, scope: "bot", botId: bot.id, path: MEMORY_INDEX_PATH },
    },
    select: { id: true },
  });
  return Boolean(revision);
}

export async function settleByRevision(prisma: Db, bot: Bot, tag: string) {
  await settleLearningWrite(prisma, tag, await learningWriteLanded(prisma, bot, tag));
}

/**
 * Settles the bot's writes a crash left pending: with `reviews` (only the review holding the bot's
 * lease asks) every review's, and any write pending past LEARNING_WRITE_SETTLE_MS.
 */
export async function settleLeftLearningWrites(prisma: Db, bot: Bot, reviews: boolean) {
  const tags = await pendingLearningWrites(prisma, bot.id, {
    reviews,
    olderThanMs: LEARNING_WRITE_SETTLE_MS,
  });
  for (const tag of tags) await settleByRevision(prisma, bot, tag);
}

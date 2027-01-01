import { randomUUID } from "node:crypto";
import type { Db } from "./dozo-learning-store-db.js";

// The fork's learning tables (migration 20270123130000_dozo_bot_learning), read and written with
// SQL: they have no model in schema.prisma. Times are timestamptz, read as UTC.

export type { LearningChangeInput } from "./dozo-learning-store-changes.js";
export {
  findLearningChange,
  learnedLines,
  listLearningChanges,
  markLearningLinesOwnerEdited,
  markLearningUndoPending,
  pendingLearningWrites,
  saveLearningChanges,
  settleLearningWrite,
} from "./dozo-learning-store-changes.js";
export {
  rejectedLearningLines,
  rejectedLearningSkills,
  rejectSkillSuggestion,
} from "./dozo-learning-store-rejections.js";

/** What a bot's row holds; a bot without one is `off`. */
export type LearningModeValue = "off" | "auto" | "ask";

/** One recorded owner turn no review has read yet. */
export type LearningTurn = {
  id: string;
  threadId: string;
  runId: string;
  messageId: string;
  /** The review may read the bot's reply; false or null (unknown): only the owner's words. */
  botReplyReadable: boolean | null;
};

/** One primary-key read: the bot's mode, `off` without a row. */
export async function learningMode(db: Db, botId: string): Promise<LearningModeValue> {
  const rows = await db.$queryRaw<Array<{ mode: LearningModeValue }>>`
    SELECT mode FROM dozo_bot_learning WHERE "botId" = ${botId}`;
  return rows[0]?.mode ?? "off";
}

/** Sets the mode. Off also drops the turns waiting for a review, so nothing is learned from them. */
export async function setLearningMode(
  db: Db,
  bot: { id: string; spaceId: string },
  mode: LearningModeValue,
): Promise<void> {
  await db.$executeRaw`
    INSERT INTO dozo_bot_learning ("botId", "spaceId", mode, "updatedAt")
    VALUES (${bot.id}, ${bot.spaceId}, ${mode}, CURRENT_TIMESTAMP)
    ON CONFLICT ("botId") DO UPDATE SET mode = EXCLUDED.mode, "updatedAt" = CURRENT_TIMESTAMP`;
  if (mode === "off") await dropLearningTurns(db, bot.id);
}

/** Drops every turn waiting for the bot's review: nothing is learned from them. */
export async function dropLearningTurns(db: Db, botId: string): Promise<void> {
  await db.$executeRaw`DELETE FROM dozo_learning_turns WHERE "botId" = ${botId}`;
}

/**
 * The newest turns kept per bot while no review reads them (no usable model, a review that keeps
 * failing); a review reads at most as many.
 */
export const LEARNING_TURNS_KEPT = 100;

/**
 * Records one turn (a run's completion can repeat: its run records it once), drops the bot's
 * turns past the newest kept, and answers how many now wait for a review. The caller runs it in
 * one transaction.
 */
export async function recordLearningTurn(
  db: Db,
  turn: Omit<LearningTurn, "id" | "botReplyReadable"> & {
    botId: string;
    spaceId: string;
    botReplyReadable: boolean;
  },
): Promise<number> {
  // Millisecond ties otherwise order successive turns by random UUID, including within one transaction.
  await db.$executeRaw`
    INSERT INTO dozo_learning_turns
      (id, "botId", "spaceId", "threadId", "runId", "messageId", "createdAt", "botReplyReadable")
    VALUES (${randomUUID()}, ${turn.botId}, ${turn.spaceId}, ${turn.threadId}, ${turn.runId},
      ${turn.messageId}, GREATEST(CURRENT_TIMESTAMP, (
        SELECT MAX("createdAt") + interval '1 millisecond'
        FROM dozo_learning_turns WHERE "botId" = ${turn.botId}
      )), ${turn.botReplyReadable})
    ON CONFLICT ("runId") DO NOTHING`;
  await db.$executeRaw`
    DELETE FROM dozo_learning_turns WHERE "botId" = ${turn.botId} AND id NOT IN (
      SELECT id FROM dozo_learning_turns WHERE "botId" = ${turn.botId}
      ORDER BY "createdAt" DESC, id DESC LIMIT ${LEARNING_TURNS_KEPT})`;
  const [row] = await db.$queryRaw<Array<{ pending: number }>>`
    SELECT count(*)::int AS pending FROM dozo_learning_turns WHERE "botId" = ${turn.botId}`;
  return row?.pending ?? 0;
}

/** The bot's waiting turns, oldest first: at most `limit`, the newest of them. */
export async function pendingLearningTurns(
  db: Db,
  botId: string,
  limit: number,
): Promise<LearningTurn[]> {
  const rows = await db.$queryRaw<LearningTurn[]>`
    SELECT id, "threadId", "runId", "messageId", "botReplyReadable" FROM (
      SELECT id, "threadId", "runId", "messageId", "botReplyReadable", "createdAt"
      FROM dozo_learning_turns
      WHERE "botId" = ${botId} ORDER BY "createdAt" DESC, id DESC LIMIT ${limit}
    ) newest ORDER BY "createdAt", id`;
  return rows;
}

/**
 * Removes the turns a review read, and every older one it left out, so the next review starts
 * after them.
 */
export async function consumeLearningTurns(
  db: Db,
  botId: string,
  turns: LearningTurn[],
): Promise<void> {
  const oldest = turns[0];
  if (!oldest) return;
  const ids = turns.map((turn) => turn.id);
  await db.$executeRaw`
    DELETE FROM dozo_learning_turns WHERE "botId" = ${botId} AND (id = ANY(${ids}::text[])
      OR "createdAt" < (SELECT "createdAt" FROM dozo_learning_turns WHERE id = ${oldest.id}))`;
}

/** How many reviews one bot may ask a model in a day. */
export const LEARNING_REVIEWS_PER_DAY = 6;

/**
 * Takes one of the bot's reviews of the last day, or answers false when it used them all. Run by
 * the review holding the bot's lease, so two never count at once.
 */
export async function takeLearningReview(
  db: Db,
  bot: { id: string; spaceId: string },
): Promise<boolean> {
  await db.$executeRaw`
    DELETE FROM dozo_learning_reviews
    WHERE "botId" = ${bot.id} AND "createdAt" <= CURRENT_TIMESTAMP - interval '1 day'`;
  const [row] = await db.$queryRaw<Array<{ used: number }>>`
    SELECT count(*)::int AS used FROM dozo_learning_reviews WHERE "botId" = ${bot.id}`;
  if ((row?.used ?? 0) >= LEARNING_REVIEWS_PER_DAY) return false;
  await db.$executeRaw`
    INSERT INTO dozo_learning_reviews (id, "botId", "spaceId", "createdAt")
    VALUES (${randomUUID()}, ${bot.id}, ${bot.spaceId}, CURRENT_TIMESTAMP)`;
  return true;
}

/**
 * The skill the bot's last review suggested while it is still an unanswered draft (null when
 * none), locking the bot's learning row (`FOR UPDATE`) in the caller's transaction, so two
 * reviews never both suggest and learning is not turned off before the caller commits.
 * Undefined without a row or with learning off: nothing is suggested.
 */
export async function lockSkillSuggestion(
  db: Db,
  botId: string,
): Promise<{ pendingSkillId: string | null } | undefined> {
  const [row] = await db.$queryRaw<Array<{ pendingSkillId: string | null }>>`
    SELECT (
      SELECT s.id FROM taught_skills s WHERE s.id = l."suggestedSkillId" AND s.status = 'draft'
    ) AS "pendingSkillId"
    FROM dozo_bot_learning l WHERE l."botId" = ${botId} AND l.mode <> 'off' FOR UPDATE OF l`;
  return row;
}

/** Records the skill a review just suggested as the bot's unanswered one. */
export async function setSkillSuggestion(db: Db, botId: string, skillId: string): Promise<void> {
  await db.$executeRaw`
    UPDATE dozo_bot_learning SET "suggestedSkillId" = ${skillId} WHERE "botId" = ${botId}`;
}

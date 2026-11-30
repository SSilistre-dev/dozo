// What a review changed in the bot's notes: recorded as pending, settled once the write is known.
import { randomUUID } from "node:crypto";
import type { DozoLearningChange } from "@rakazo/contracts";
import type { Db } from "./dozo-learning-store-db.js";
import { CHANGES_KEPT } from "./dozo-learning-store-db.js";
import { rejectLines } from "./dozo-learning-store-rejections.js";

/** A line a review wrote that is still its own: not undone, its line as it left it. */
type LearnedLine = { id: string; after: string };

/**
 * The review's own lines: changes that set a line, not undone, not taken over by a later change
 * and not edited by the owner, newest first.
 */
export async function learnedLines(db: Db, botId: string): Promise<LearnedLine[]> {
  return db.$queryRaw<LearnedLine[]>`
    SELECT id, "after" FROM dozo_learning_changes
    WHERE "botId" = ${botId} AND "undoneAt" IS NULL AND "supersededBy" IS NULL
      AND "ownerEditedAt" IS NULL AND kind IN ('add', 'update')
    ORDER BY "createdAt" DESC, id DESC LIMIT ${CHANGES_KEPT}`;
}

/**
 * Marks as the owner's the changes (by id) whose line the owner changed or removed in the memory
 * panel, so no review edits that line again or writes it back.
 */
export async function markLearningLinesOwnerEdited(db: Db, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const edited = await db.$queryRaw<
    Array<{ botId: string; spaceId: string; after: string | null }>
  >`
    UPDATE dozo_learning_changes SET "ownerEditedAt" = CURRENT_TIMESTAMP
    WHERE id = ANY(${ids}::text[]) AND "ownerEditedAt" IS NULL
    RETURNING "botId", "spaceId", "after"`;
  await rejectLines(db, edited);
}

export type LearningChangeInput = {
  kind: "add" | "update" | "remove";
  before: string | null;
  after: string | null;
};

/**
 * Records what one review changed, in order, as pending under `tag` until its write of the
 * notes is settled, and forgets changes past the newest kept. A change takes over from every live
 * older change whose line it replaced or wrote again.
 */
export async function saveLearningChanges(
  db: Db,
  bot: { id: string; spaceId: string },
  source: { threadId: string | null; messageId: string | null },
  changes: LearningChangeInput[],
  tag: string,
): Promise<void> {
  const at = Date.now();
  for (const [index, change] of changes.entries()) {
    // One review's changes are listed in the order they were made.
    const createdAt = new Date(at + index).toISOString();
    const id = randomUUID();
    await db.$executeRaw`
      INSERT INTO dozo_learning_changes
        (id, "botId", "spaceId", "threadId", "messageId", kind, "before", "after", "createdAt",
         pending, "pendingTag", "pendingSince")
      VALUES (${id}, ${bot.id}, ${bot.spaceId}, ${source.threadId}, ${source.messageId},
        ${change.kind}, ${change.before}, ${change.after}, ${createdAt}::timestamptz,
        'apply', ${tag}, CURRENT_TIMESTAMP)`;
    await db.$executeRaw`
      UPDATE dozo_learning_changes SET "supersededBy" = ${id}
      WHERE id <> ${id} AND "undoneAt" IS NULL AND "supersededBy" IS NULL AND kind <> 'remove'
        AND ("after" = ${change.before} OR "after" = ${change.after}) AND "botId" = ${bot.id}`;
  }
  await db.$executeRaw`
    DELETE FROM dozo_learning_changes WHERE "botId" = ${bot.id} AND id NOT IN (
      SELECT id FROM dozo_learning_changes WHERE "botId" = ${bot.id}
      ORDER BY "createdAt" DESC, id DESC LIMIT ${CHANGES_KEPT})`;
}

/** Marks one change's undo as under way under `tag`; false when it is undone or already pending. */
export async function markLearningUndoPending(
  db: Db,
  changeId: string,
  tag: string,
): Promise<boolean> {
  const marked = await db.$executeRaw`
    UPDATE dozo_learning_changes
    SET pending = 'undo', "pendingTag" = ${tag}, "pendingSince" = CURRENT_TIMESTAMP
    WHERE id = ${changeId} AND "undoneAt" IS NULL AND pending IS NULL`;
  return marked === 1;
}

/**
 * Settles the changes of one write of the notes. Landed: a review's changes stop being pending,
 * an undo marks its change undone and hands the lines it took over back to the changes it took
 * them from. Not landed: a review's changes are deleted (and the lines they took over handed
 * back), an undo stops being pending.
 */
export async function settleLearningWrite(db: Db, tag: string, landed: boolean): Promise<void> {
  if (landed) {
    const undone = await db.$queryRaw<
      Array<{ id: string; botId: string; spaceId: string; after: string | null }>
    >`
      UPDATE dozo_learning_changes SET "undoneAt" = CURRENT_TIMESTAMP
      WHERE "pendingTag" = ${tag} AND pending = 'undo' AND "undoneAt" IS NULL
      RETURNING id, "botId", "spaceId", "after"`;
    // An undone add or update is a line the owner turned down; an undone remove puts one back.
    await rejectLines(db, undone);
    for (const { id } of undone)
      await db.$executeRaw`
        UPDATE dozo_learning_changes SET "supersededBy" = NULL WHERE "supersededBy" = ${id}`;
    await db.$executeRaw`
      UPDATE dozo_learning_changes SET pending = NULL, "pendingTag" = NULL, "pendingSince" = NULL
      WHERE "pendingTag" = ${tag}`;
    return;
  }
  const dropped = await db.$queryRaw<Array<{ id: string }>>`
    DELETE FROM dozo_learning_changes WHERE "pendingTag" = ${tag} AND pending = 'apply'
    RETURNING id`;
  const ids = dropped.map((row) => row.id);
  if (ids.length)
    await db.$executeRaw`
      UPDATE dozo_learning_changes SET "supersededBy" = NULL
      WHERE "supersededBy" = ANY(${ids}::text[])`;
  await db.$executeRaw`
    UPDATE dozo_learning_changes SET pending = NULL, "pendingTag" = NULL, "pendingSince" = NULL
    WHERE "pendingTag" = ${tag}`;
}

/**
 * Tags of the bot's writes left pending: with `reviews`, every one of a review (only the review
 * holding the bot's lease asks, so none of them is under way), and any pending longer than
 * `olderThanMs`, which no write takes.
 */
export async function pendingLearningWrites(
  db: Db,
  botId: string,
  options: { reviews: boolean; olderThanMs: number },
): Promise<string[]> {
  const seconds = options.olderThanMs / 1000;
  const rows = await db.$queryRaw<Array<{ tag: string }>>`
    SELECT DISTINCT "pendingTag" AS tag FROM dozo_learning_changes
    WHERE "botId" = ${botId} AND "pendingTag" IS NOT NULL
      AND ((${options.reviews} AND pending = 'apply')
        OR "pendingSince" <= CURRENT_TIMESTAMP - ${seconds}::float8 * interval '1 second')`;
  return rows.map((row) => row.tag);
}

type ChangeRow = {
  id: string;
  botId: string;
  kind: DozoLearningChange["kind"];
  before: string | null;
  after: string | null;
  createdAt: Date;
  undoneAt: Date | null;
  supersededBy?: string | null;
  ownerEditedAt?: Date | null;
  pending?: "apply" | "undo" | null;
};

const toChange = ({
  botId: _botId,
  supersededBy: _supersededBy,
  ownerEditedAt: _ownerEditedAt,
  pending: _pending,
  ...row
}: ChangeRow): DozoLearningChange => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
  undoneAt: row.undoneAt?.toISOString() ?? null,
});

/** The bot's latest changes, newest first, a pending one included. */
export async function listLearningChanges(
  db: Db,
  botId: string,
  limit: number,
): Promise<DozoLearningChange[]> {
  const rows = await db.$queryRaw<ChangeRow[]>`
    SELECT id, "botId", kind, "before", "after",
      "createdAt" AT TIME ZONE 'UTC' AS "createdAt", "undoneAt" AT TIME ZONE 'UTC' AS "undoneAt"
    FROM dozo_learning_changes WHERE "botId" = ${botId}
    ORDER BY "createdAt" DESC, id DESC LIMIT ${limit}`;
  return rows.map(toChange);
}

/** A change as an undo reads it: with its bot, and whatever makes its line no longer its own. */
type FoundLearningChange = DozoLearningChange & {
  botId: string;
  supersededBy: string | null;
  ownerEdited: boolean;
  pending: "apply" | "undo" | null;
};

/** One change of the Space. */
export async function findLearningChange(
  db: Db,
  spaceId: string,
  changeId: string,
): Promise<FoundLearningChange | undefined> {
  const [row] = await db.$queryRaw<ChangeRow[]>`
    SELECT id, "botId", kind, "before", "after", "supersededBy", pending,
      "createdAt" AT TIME ZONE 'UTC' AS "createdAt", "undoneAt" AT TIME ZONE 'UTC' AS "undoneAt",
      "ownerEditedAt" AT TIME ZONE 'UTC' AS "ownerEditedAt"
    FROM dozo_learning_changes WHERE id = ${changeId} AND "spaceId" = ${spaceId}`;
  return (
    row && {
      ...toChange(row),
      botId: row.botId,
      supersededBy: row.supersededBy ?? null,
      ownerEdited: Boolean(row.ownerEditedAt),
      pending: row.pending ?? null,
    }
  );
}

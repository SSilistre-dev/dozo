// The lines and skills the owner turned down, which a review is never to write or suggest again.
import { randomUUID } from "node:crypto";
import type { Db } from "./dozo-learning-store-db.js";
import { CHANGES_KEPT } from "./dozo-learning-store-db.js";

/**
 * Lines the owner turned down, newest first: a learned line they undid, or changed or removed
 * in the memory panel. A review is not to write them again. They are kept apart from the changes
 * (dozo_learning_rejections, with no link to a chat), so deleting the chat a line came from does
 * not let it be learned again.
 */
export async function rejectedLearningLines(db: Db, botId: string): Promise<string[]> {
  return rejected(db, botId, "note");
}

/** Names of skills a review suggested and the owner dismissed, newest first. */
export async function rejectedLearningSkills(db: Db, botId: string): Promise<string[]> {
  return rejected(db, botId, "skill");
}

async function rejected(db: Db, botId: string, kind: "note" | "skill"): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ text: string }>>`
    SELECT text FROM dozo_learning_rejections WHERE "botId" = ${botId} AND kind = ${kind}
    ORDER BY "createdAt" DESC, id DESC LIMIT ${CHANGES_KEPT}`;
  return rows.map((row) => row.text);
}

/**
 * Keeps these lines as turned down, and forgets the bot's of their kind past the newest kept, so
 * dismissed skills never push out turned-down notes.
 */
export async function rejectLines(
  db: Db,
  rows: ReadonlyArray<{ botId: string; spaceId: string; after: string | null }>,
  kind: "note" | "skill" = "note",
): Promise<void> {
  for (const row of rows) {
    if (row.after === null) continue;
    await db.$executeRaw`
      INSERT INTO dozo_learning_rejections (id, "botId", "spaceId", text, kind, "createdAt")
      VALUES (${randomUUID()}, ${row.botId}, ${row.spaceId}, ${row.after}, ${kind},
        CURRENT_TIMESTAMP)`;
    await db.$executeRaw`
      DELETE FROM dozo_learning_rejections WHERE "botId" = ${row.botId} AND kind = ${kind}
        AND id NOT IN (
          SELECT id FROM dozo_learning_rejections WHERE "botId" = ${row.botId} AND kind = ${kind}
          ORDER BY "createdAt" DESC, id DESC LIMIT ${CHANGES_KEPT})`;
  }
}

/**
 * After a skill was deleted: when it was the bot's suggested one, its name is kept as turned down
 * and the suggestion is over. Only the first of two deletes finds it, so it is kept once.
 */
export async function rejectSkillSuggestion(
  db: Db,
  skill: { id: string; botId: string; spaceId: string; name: string },
): Promise<boolean> {
  const cleared = await db.$executeRaw`
    UPDATE dozo_bot_learning SET "suggestedSkillId" = NULL
    WHERE "botId" = ${skill.botId} AND "suggestedSkillId" = ${skill.id}`;
  if (cleared !== 1) return false;
  await rejectLines(
    db,
    [{ botId: skill.botId, spaceId: skill.spaceId, after: skill.name }],
    "skill",
  );
  return true;
}

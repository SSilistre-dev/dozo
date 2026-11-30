// Forgetting what was typed in skills a previous release left with it.
import { parseRecording } from "@rakazo/adapters";
import { TeachRecordingSchema } from "@rakazo/contracts";
import { forgetTeachTyping, teachTypingForgotten } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { JsonColumnMismatchError, readJsonColumn, reportJsonColumnOnce } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";

/** Skills one pass of `forgetOldTeachTyping` looks at. */
export const FORGET_PAGE = 100;

/**
 * Forgets what was typed in skills whose recording still holds it: ones the previous release
 * drafted or saved while this one was being deployed (and any the migration did not reach). As a
 * draft does, each typed run becomes one event and each window title its application; their
 * values are gone for good, so their review shows none. A live recording is left alone. Called
 * where skills are read and by the API's slow sweep, which pages on with `after`: skills are
 * looked at in id order, `FORGET_PAGE` at a time. A recording not in its stored shape is reported
 * and left as it is, so it holds back neither the read nor the skills after it. Returns how many
 * skills it looked at and the last one's id.
 */
export async function forgetOldTeachTyping(
  prisma: PrismaClient,
  scope: { spaceId?: string; botId?: string; skillId?: string; after?: string },
): Promise<{ looked: number; last: string | null }> {
  const { spaceId = null, botId = null, skillId = null, after = null } = scope;
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM taught_skills
    WHERE status <> 'recording'
      AND (${skillId}::text IS NULL OR id = ${skillId}::text)
      AND (${spaceId}::text IS NULL OR "spaceId" = ${spaceId}::text)
      AND (${botId}::text IS NULL OR "botId" = ${botId}::text)
      AND (${after}::text IS NULL OR id > ${after}::text)
      AND COALESCE(recording->'dozoScrubbed', 'false'::jsonb) <> 'true'::jsonb
      AND ((jsonb_typeof(recording->'events') = 'array'
          AND jsonb_array_length(recording->'events') > 0)
        OR (jsonb_typeof(recording->'snapshots') = 'array'
          AND jsonb_array_length(recording->'snapshots') > 0))
    ORDER BY id
    LIMIT ${FORGET_PAGE}`;
  for (const { id } of rows) {
    const row = { table: "taught_skills", column: "recording", id };
    try {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT id FROM taught_skills WHERE id = ${id} FOR UPDATE`;
        const skill = await tx.taughtSkill.findUnique({ where: { id } });
        if (!skill || skill.status === "recording" || teachTypingForgotten(skill.recording)) return;
        // Checked item by item; the parse below keeps what the schema would strip (`typed`).
        readJsonColumn(TeachRecordingSchema, skill.recording, row, "reject");
        const recording = forgetTeachTyping(parseRecording(skill.recording), false);
        // In SQL, so the skill keeps its place in the list (ordered by its last edit).
        await tx.$executeRaw`
          UPDATE taught_skills SET recording = ${JSON.stringify(recording)}::jsonb WHERE id = ${id}`;
      });
    } catch (error) {
      if (!(error instanceof JsonColumnMismatchError)) throw error;
      reportJsonColumnOnce("A taught skill's recording cannot have its typing forgotten", row);
    }
  }
  return { looked: rows.length, last: rows.at(-1)?.id ?? null };
}

/** Reading skills forgets old typing first, and still reads when that fails. */
export function forgetBeforeReading(
  prisma: PrismaClient,
  scope: Parameters<typeof forgetOldTeachTyping>[1],
) {
  return bestEffort("forget old typing before reading skills", forgetOldTeachTyping(prisma, scope));
}

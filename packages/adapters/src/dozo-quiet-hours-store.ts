import type { JobPublisher } from "@rakazo/adapter-kit";
import { routineWakeupJob } from "@rakazo/adapter-kit";
import type { DozoQuietNotifications, DozoQuietRange } from "@rakazo/contracts";
import { dozoQuietHoursOf } from "@rakazo/contracts";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { DozoQuietHoursChange } from "./dozo-quiet-hours-clock.js";
import {
  dozoInQuietHours,
  dozoQuietHoursEnd,
  dozoQuietRangesAfter,
  withFirstHours,
} from "./dozo-quiet-hours-clock.js";

// The account's quiet hours in the database: reading them and saving a change (see
// dozo-quiet-hours.ts).

/** Both quiet-hours tables as one row selects them; array_agg gives null for no ranges. */
export interface QuietColumns {
  startMinute: number | null;
  endMinute: number | null;
  rangeStarts?: number[] | null;
  rangeEnds?: number[] | null;
  rangeDays?: number[] | null;
}

/**
 * The account's ranges. Every save writes the previous release's single range as the first
 * range's times, in the same transaction, so while a deploy (or a rollback) runs that release
 * the two tables tell what it did since: its range gone means it turned quiet hours off, and
 * other times mean it changed them, which go on the first range as a save of `hours` does. With
 * no rows of the fork's own, its single range is one on every day.
 */
export function quietRanges(row: QuietColumns | undefined): DozoQuietRange[] {
  const legacy =
    row?.startMinute != null && row.endMinute != null
      ? { startMinute: row.startMinute, endMinute: row.endMinute }
      : null;
  if (!row?.rangeStarts?.length) return legacy ? withFirstHours([], legacy) : [];
  if (!legacy) return [];
  // The three arrays come from the same rows in the same order.
  const ends = row.rangeEnds as number[];
  const days = row.rangeDays as number[];
  const ranges = row.rangeStarts.map((startMinute, index) => ({
    startMinute,
    endMinute: ends[index] as number,
    days: days[index] as number,
  }));
  return withFirstHours(ranges, legacy);
}

/** The quiet-hours tables of one account, as one row. */
function selectQuiet(db: Pick<PrismaClient, "$queryRaw">, userId: string) {
  return db.$queryRaw<Array<QuietColumns & { notifications: DozoQuietNotifications | null }>>`
    SELECT q."startMinute", q."endMinute", r."rangeStarts", r."rangeEnds", r."rangeDays",
      n.mode AS "notifications"
    FROM (SELECT ${userId}::text AS id) u
    LEFT JOIN dozo_quiet_hours q ON q."userId" = u.id
    LEFT JOIN LATERAL (
      SELECT array_agg("startMinute" ORDER BY position) AS "rangeStarts",
        array_agg("endMinute" ORDER BY position) AS "rangeEnds",
        array_agg(days::int ORDER BY position) AS "rangeDays"
      FROM dozo_quiet_hour_ranges WHERE "userId" = u.id) r ON true
    LEFT JOIN dozo_quiet_notifications n ON n."userId" = u.id`;
}

/** The account's quiet hours, in the order they were saved; an empty list when they are off. */
export async function readDozoQuietHours(
  prisma: PrismaClient,
  userId: string,
): Promise<DozoQuietRange[]> {
  return quietRanges((await selectQuiet(prisma, userId))[0]);
}

/** The account's quiet hours and what its pushes do inside them. */
export async function readDozoQuietState(
  prisma: PrismaClient,
  userId: string,
): Promise<{ ranges: DozoQuietRange[]; notifications: DozoQuietNotifications }> {
  const [row] = await selectQuiet(prisma, userId);
  return { ranges: quietRanges(row), notifications: row?.notifications ?? "wait" };
}

type QuietTx = Pick<PrismaClient, "$queryRaw" | "$executeRaw" | "user">;

/** One save at a time per account, until the transaction ends. */
async function lockQuiet(tx: QuietTx, userId: string) {
  await tx.$queryRaw`
    SELECT pg_advisory_xact_lock(hashtextextended(${`dozo-quiet-hours:${userId}`}, 0))::text AS "lock"`;
}

/**
 * Moves the pushes and alerts held for the account's quiet hours (the push.held and alert.held
 * jobs) to when the hours as saved now end, or to now when they no longer hold them, in the
 * save's transaction. A job already running is left to deliver.
 */
async function moveHeldNotices(tx: QuietTx, userId: string) {
  const [row] = await selectQuiet(tx, userId);
  const user = await tx.user.findUnique({ where: { id: userId }, select: { timezone: true } });
  const ranges = quietRanges(row);
  const timeZone = user?.timezone ?? "UTC";
  const now = new Date();
  const holds =
    (row?.notifications ?? "wait") === "wait" &&
    ranges.length > 0 &&
    dozoInQuietHours(ranges, now, timeZone);
  const runAt = holds ? dozoQuietHoursEnd(ranges, now, timeZone) : now;
  await tx.$executeRaw`
    UPDATE graphile_worker._private_jobs SET run_at = ${runAt.toISOString()}::timestamptz
    WHERE locked_at IS NULL
      AND (starts_with(key, ${`push.held:${userId}:`}) OR starts_with(key, ${`alert.held:${userId}:`}))`;
}

/** Sets what the account's pushes and alerts do inside its quiet hours. */
export async function saveDozoQuietNotifications(
  prisma: PrismaClient,
  userId: string,
  notifications: DozoQuietNotifications,
): Promise<void> {
  await runAsSystem("set what an account's notices do in quiet hours", () =>
    prisma.$transaction(async (tx) => {
      await lockQuiet(tx, userId);
      await tx.$executeRaw`
        INSERT INTO dozo_quiet_notifications ("userId", mode) VALUES (${userId}, ${notifications})
        ON CONFLICT ("userId") DO UPDATE SET mode = EXCLUDED.mode, "updatedAt" = CURRENT_TIMESTAMP`;
      await moveHeldNotices(tx, userId);
    }),
  );
}

interface SaveDeps {
  prisma: PrismaClient;
  jobs: JobPublisher;
  events?: Pick<ThreadEvents, "publishSpaceChange">;
}

/**
 * Changes the account's quiet hours (see {@link dozoQuietRangesAfter}), or clears them with no
 * ranges, and returns what they are now. Routines held for the old hours go back to when they were
 * due and wake now, so the new hours decide again whether they run or wait; held pushes and alerts
 * move to the new end.
 */
export async function saveDozoQuietHours(
  deps: SaveDeps,
  userId: string,
  change: DozoQuietHoursChange,
): Promise<DozoQuietRange[]> {
  const { ranges, released } = await runAsSystem(
    "set an account's quiet hours and release its routines",
    () =>
      deps.prisma.$transaction(async (tx) => {
        // One save at a time per account, so two at once cannot both write position 0, and new
        // times for the first range land on the ranges as they are.
        await lockQuiet(tx, userId);
        const current = "hours" in change ? quietRanges((await selectQuiet(tx, userId))[0]) : [];
        const ranges = dozoQuietRangesAfter(current, change);
        await tx.$executeRaw`DELETE FROM dozo_quiet_hour_ranges WHERE "userId" = ${userId}`;
        if (ranges.length)
          await tx.$executeRaw`
          INSERT INTO dozo_quiet_hour_ranges ("userId", position, "startMinute", "endMinute", days)
          SELECT ${userId}, r.position - 1, r."startMinute", r."endMinute", r.days
          FROM unnest(${ranges.map((range) => range.startMinute)}::int[],
            ${ranges.map((range) => range.endMinute)}::int[],
            ${ranges.map((range) => range.days)}::int[])
            WITH ORDINALITY AS r("startMinute", "endMinute", days, position)`;
        // The previous release reads only this table while a deploy runs: it gets the first range,
        // on every day, which is close enough for those few minutes. Always written with the first
        // range's times, it also tells a later read what that release changed (quietRanges).
        const hours = dozoQuietHoursOf(ranges);
        if (hours) {
          await tx.$executeRaw`
          INSERT INTO dozo_quiet_hours ("userId", "startMinute", "endMinute")
          VALUES (${userId}, ${hours.startMinute}, ${hours.endMinute})
          ON CONFLICT ("userId") DO UPDATE SET "startMinute" = EXCLUDED."startMinute",
            "endMinute" = EXCLUDED."endMinute", "updatedAt" = CURRENT_TIMESTAMP`;
        } else {
          await tx.$executeRaw`DELETE FROM dozo_quiet_hours WHERE "userId" = ${userId}`;
        }
        // Times as UTC wall clocks: the client reads a timestamptz in the session's zone as if it
        // were UTC, so a database in another zone would shift them (dozo/AGENTS.md).
        const held = await tx.$queryRaw<
          Array<{ routineId: string; spaceId: string; dueAt: Date; heldUntil: Date }>
        >`
        SELECT h."routineId", r."spaceId", h."dueAt" AT TIME ZONE 'UTC' AS "dueAt",
          h."heldUntil" AT TIME ZONE 'UTC' AS "heldUntil"
        FROM dozo_routine_holds h JOIN routines r ON r.id = h."routineId"
        WHERE r."userId" = ${userId} AND r.active AND h."heldUntil" > CURRENT_TIMESTAMP
          AND h.crons = r.crons AND h.timezone = r.timezone`;
        const woken: typeof held = [];
        for (const hold of held) {
          // Only a routine still waiting on this hold moves; an edit since then already rescheduled it.
          const { count } = await tx.routine.updateMany({
            where: { id: hold.routineId, active: true, nextRunAt: hold.heldUntil },
            data: { nextRunAt: hold.dueAt },
          });
          if (count === 1) woken.push(hold);
        }
        await moveHeldNotices(tx, userId);
        return { ranges, released: woken };
      }),
  );
  for (const spaceId of new Set(released.map((hold) => hold.spaceId)))
    await bestEffort(
      "quiet hours routine change",
      deps.events?.publishSpaceChange?.(spaceId, "routines"),
    );
  // After the commit, like every routine write; a failed enqueue is repaired by the reconciler.
  for (const hold of released)
    await bestEffort(
      "quiet hours routine wakeup",
      deps.jobs.enqueue(routineWakeupJob(hold.routineId, hold.dueAt)),
    );
  return ranges;
}

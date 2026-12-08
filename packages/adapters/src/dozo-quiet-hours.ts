import type { JobPublisher } from "@rakazo/adapter-kit";
import { routineWakeupJob } from "@rakazo/adapter-kit";
import { isOneShotRoutineCrons, nextRoutineRunDateAcross } from "@rakazo/core";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { dozoInQuietHours, dozoQuietHoursEnd } from "./dozo-quiet-hours-clock.js";
import type { QuietColumns } from "./dozo-quiet-hours-store.js";
import { quietRanges } from "./dozo-quiet-hours-store.js";

// The suggestion reaches the API through this module, which the adapters index already exports.
export * from "./dozo-quiet-hours-suggest.js";
// So do the notify levels, which share the account's notification settings with quiet hours.
export {
  readBotNeededOnly,
  readDeviceLevel,
  writeBotNeededOnly,
  writeDeviceLevel,
} from "./notifications/dozo-notify-levels.js";

/** A missed scheduled run still starts when it is at most this late, once; older ones are skipped. */
export const DOZO_ROUTINE_CATCH_UP_MS = 12 * 60 * 60_000;

export type { DozoQuietHoursChange } from "./dozo-quiet-hours-clock.js";
export {
  dozoInQuietHours,
  dozoQuietHoursCoverWeek,
  dozoQuietHoursEnd,
  dozoQuietRangesAfter,
} from "./dozo-quiet-hours-clock.js";
export {
  readDozoQuietHours,
  readDozoQuietState,
  saveDozoQuietHours,
  saveDozoQuietNotifications,
} from "./dozo-quiet-hours-store.js";

interface WakeDeps {
  prisma: PrismaClient;
  jobs: JobPublisher;
  events: Pick<ThreadEvents, "publishSpaceChange">;
}

interface WakingRoutine {
  id: string;
  spaceId: string;
  userId: string;
  crons: string[];
  timezone: string;
  watch: unknown;
}

/**
 * Called when a routine's due wake fires, before it runs. Returns true when this wake is taken
 * care of here and the routine must not run now:
 * - a wake that ends a quiet-hours hold puts the routine back on the occurrence it held and
 *   wakes that, so the run keeps its due time (and shows as late) and its schedule its phase;
 * - a scheduled run missed by more than {@link DOZO_ROUTINE_CATCH_UP_MS}, with no occurrence
 *   inside that window either, is skipped: a recurring routine moves to its next occurrence, a
 *   one-time one ends;
 * - during the owner's quiet hours the routine waits for their end. Hourly ticks inside them
 *   become one run, and a change check looks once.
 * A hold counts only while the routine keeps the schedule it was held under.
 */
export async function dozoHoldRoutine<Deps extends WakeDeps>(
  deps: Deps,
  routine: WakingRoutine,
  scheduledAt: Date,
  wake: (deps: Deps, routineId: string, scheduledFor: string) => Promise<void>,
): Promise<boolean> {
  // Optional, like a run's lateness: a failed read leaves the routine to run as it always did.
  const rows = await bestEffort(
    "routine quiet hours",
    (async () =>
      deps.prisma.$queryRaw<
        Array<
          QuietColumns & { dueAt: Date | null; heldUntil: Date | null; timezone: string | null }
        >
      >`
    SELECT h."dueAt" AT TIME ZONE 'UTC' AS "dueAt", h."heldUntil" AT TIME ZONE 'UTC' AS "heldUntil",
      q."startMinute", q."endMinute", r."rangeStarts", r."rangeEnds", r."rangeDays", u.timezone
    FROM "user" u
    LEFT JOIN dozo_quiet_hours q ON q."userId" = u.id
    LEFT JOIN LATERAL (
      SELECT array_agg("startMinute" ORDER BY position) AS "rangeStarts",
        array_agg("endMinute" ORDER BY position) AS "rangeEnds",
        array_agg(days::int ORDER BY position) AS "rangeDays"
      FROM dozo_quiet_hour_ranges WHERE "userId" = u.id) r ON true
    LEFT JOIN dozo_routine_holds h ON h."routineId" = ${routine.id}
      AND h.crons = ${routine.crons}::text[] AND h.timezone = ${routine.timezone}
    WHERE u.id = ${routine.userId}`)(),
  );
  if (!rows) return false;
  const [state] = rows;
  const now = new Date();
  const changed = (spaceId: string) =>
    bestEffort("routine hold change", deps.events.publishSpaceChange?.(spaceId, "routines"));

  if (state?.dueAt && state.heldUntil?.getTime() === scheduledAt.getTime()) {
    const restored = await deps.prisma.routine.updateMany({
      where: { id: routine.id, active: true, nextRunAt: scheduledAt },
      data: { nextRunAt: state.dueAt },
    });
    if (restored.count === 1) await wake(deps, routine.id, state.dueAt.toISOString());
    return true;
  }

  if (routine.watch == null) {
    // A held run counts as due when its hold ended: the owner chose that wait.
    const heldUntil =
      state?.dueAt?.getTime() === scheduledAt.getTime() ? (state.heldUntil?.getTime() ?? 0) : 0;
    const dueFrom = Math.max(scheduledAt.getTime(), heldUntil);
    const windowStart = new Date(now.getTime() - DOZO_ROUTINE_CATCH_UP_MS);
    const recent =
      now.getTime() - dueFrom <= DOZO_ROUTINE_CATCH_UP_MS ||
      (nextRoutineRunDateAcross(
        routine.crons,
        scheduledAt,
        windowStart,
        routine.timezone,
      )?.getTime() ?? Number.POSITIVE_INFINITY) <= now.getTime();
    if (!recent) {
      const oneShot = isOneShotRoutineCrons(routine.crons);
      const nextRunAt = oneShot
        ? null
        : nextRoutineRunDateAcross(routine.crons, scheduledAt, now, routine.timezone);
      // A repeat with no schedule that parses runs once and then pauses, as it always has.
      if (!oneShot && !nextRunAt) return false;
      const skipped = await deps.prisma.routine.updateMany({
        where: { id: routine.id, active: true, nextRunAt: scheduledAt },
        data: { nextRunAt, ...(nextRunAt ? {} : { active: false }) },
      });
      if (skipped.count !== 1) return true;
      getLogger().info("routine.missed", {
        "routine.id": routine.id,
        "routine.due_at": scheduledAt.toISOString(),
      });
      await changed(routine.spaceId);
      if (nextRunAt) await deps.jobs.enqueue(routineWakeupJob(routine.id, nextRunAt));
      return true;
    }
  }

  const ranges = quietRanges(state);
  if (!ranges.length) return false;
  const zone = state?.timezone ?? routine.timezone;
  if (!dozoInQuietHours(ranges, now, zone)) return false;
  const heldUntil = dozoQuietHoursEnd(ranges, now, zone);
  const held = await deps.prisma.$transaction(async (tx) => {
    const moved = await tx.routine.updateMany({
      where: { id: routine.id, active: true, nextRunAt: scheduledAt },
      data: { nextRunAt: heldUntil },
    });
    if (moved.count !== 1) return false;
    await tx.$executeRaw`
      INSERT INTO dozo_routine_holds ("routineId", "dueAt", "heldUntil", crons, timezone)
      VALUES (${routine.id}, ${scheduledAt.toISOString()}::timestamptz,
        ${heldUntil.toISOString()}::timestamptz, ${routine.crons}::text[], ${routine.timezone})
      ON CONFLICT ("routineId") DO UPDATE SET "dueAt" = EXCLUDED."dueAt",
        "heldUntil" = EXCLUDED."heldUntil", crons = EXCLUDED.crons, timezone = EXCLUDED.timezone`;
    return true;
  });
  if (held) {
    await changed(routine.spaceId);
    await deps.jobs.enqueue(routineWakeupJob(routine.id, heldUntil));
  }
  return true;
}

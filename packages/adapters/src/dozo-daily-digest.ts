import type { JobPublisher } from "@rakazo/adapter-kit";
import { routineJobKey, routineWakeupJob } from "@rakazo/adapter-kit";
import { nextRoutineRunDateAcross } from "@rakazo/core";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  lockRows,
  runAsSystem,
  spaceTakesWork,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { DOZO_DIGEST_ROUTINE_PROMPT } from "./dozo-daily-digest.prompt.js";
import { collectDozoDigest } from "./dozo-daily-digest-collect.js";
import { formatDozoDigest, language, TEXT } from "./dozo-daily-digest-format.js";
import { lockDozoRoutineChat } from "./dozo-routine-chat.js";

export { collectDozoDigest } from "./dozo-daily-digest-collect.js";
export type { DozoDigestContent } from "./dozo-daily-digest-format.js";
export { formatDozoDigest } from "./dozo-daily-digest-format.js";

/**
 * The daily digest is a routine with a row in `dozo_daily_digest`: it wakes like any routine
 * (quiet hours and the 12-hour catch-up apply), but writes one message from saved data in its
 * bot's chat instead of starting a model run, and nothing on a day with nothing to say.
 */

/** The account's digest: which bot's chat it goes to, at which minute past local midnight. */
export interface DozoDailyDigest {
  botId: string;
  minute: number;
}

/** As read back: the minute is null once the routine's schedule was edited into another shape. */
export interface DozoDailyDigestState {
  botId: string;
  botName: string;
  minute: number | null;
}

/** The cron of a daily run at `minute` past local midnight. */
export function dozoDigestCron(minute: number): string {
  return `${minute % 60} ${Math.floor(minute / 60)} * * *`;
}

/** The minute a digest cron runs at, or null for one edited into something else. */
export function dozoDigestMinute(crons: string[]): number | null {
  const match = crons.length === 1 ? /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(crons[0] ?? "") : null;
  if (!match) return null;
  const minute = Number(match[1]);
  const hour = Number(match[2]);
  return minute < 60 && hour < 24 ? hour * 60 + minute : null;
}

export async function readDozoDailyDigest(
  prisma: PrismaClient,
  userId: string,
): Promise<DozoDailyDigestState | null> {
  const rows = await prisma.$queryRaw<
    Array<{ botId: string; botName: string; crons: string[]; active: boolean }>
  >`
    SELECT r."botId", b.name AS "botName", r.crons, r.active FROM dozo_daily_digest d
    JOIN routines r ON r.id = d."routineId" JOIN bots b ON b.id = r."botId"
    WHERE d."userId" = ${userId} AND r."userId" = ${userId}`;
  const row = rows[0];
  if (!row?.active) return null;
  return { botId: row.botId, botName: row.botName, minute: dozoDigestMinute(row.crons) };
}

interface SaveDeps {
  prisma: PrismaClient;
  jobs: JobPublisher;
  events?: Pick<ThreadEvents, "publishSpaceChange">;
  now?: () => Date;
}

/**
 * Turns the account's digest on, moves it, or turns it off. The bot is the caller's to check.
 * A digest on the same bot keeps its routine; another bot gets a new one in that bot's Space.
 */
export async function saveDozoDailyDigest(
  deps: SaveDeps,
  userId: string,
  digest: (DozoDailyDigest & { spaceId: string }) | null,
): Promise<void> {
  const now = deps.now?.() ?? new Date();
  const changed = await runAsSystem("set an account's daily digest", () =>
    deps.prisma.$transaction(async (tx) => {
      // One save per account at a time, even its first: two would each make a routine.
      await lockRows(tx, { user: userId });
      // A routine handed to someone else (its owner left the Space) is no longer this digest.
      const [current] = await tx.$queryRaw<
        Array<{ routineId: string; botId: string; spaceId: string }>
      >`
        SELECT r.id AS "routineId", r."botId", r."spaceId" FROM dozo_daily_digest d
        JOIN routines r ON r.id = d."routineId"
        WHERE d."userId" = ${userId} AND r."userId" = ${userId}`;
      const spaces = new Set<string>();
      let removed: string | null = null;
      if (current && current.botId !== digest?.botId) {
        await tx.routine.deleteMany({ where: { id: current.routineId } });
        spaces.add(current.spaceId);
        removed = current.routineId;
      }
      if (!digest) {
        await tx.$executeRaw`DELETE FROM dozo_daily_digest WHERE "userId" = ${userId}`;
        return { spaces, removed, wake: null };
      }
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { timezone: true, locale: true },
      });
      const timezone = user?.timezone ?? "UTC";
      const crons = [dozoDigestCron(digest.minute)];
      const nextRunAt = nextRoutineRunDateAcross(crons, now, now, timezone);
      const schedule = { crons, timezone, active: true, nextRunAt };
      let routineId: string;
      if (current && current.botId === digest.botId) {
        routineId = current.routineId;
        await tx.routine.update({ where: { id: routineId }, data: schedule });
      } else {
        const row = await tx.routine.create({
          data: {
            spaceId: digest.spaceId,
            botId: digest.botId,
            userId,
            name: TEXT[language(user?.locale)].name,
            prompt: DOZO_DIGEST_ROUTINE_PROMPT,
            notify: false,
            ...schedule,
          },
          select: { id: true },
        });
        routineId = row.id;
        await tx.$executeRaw`
          INSERT INTO dozo_daily_digest ("userId", "routineId") VALUES (${userId}, ${routineId})
          ON CONFLICT ("userId") DO UPDATE SET "routineId" = EXCLUDED."routineId"`;
      }
      spaces.add(digest.spaceId);
      return { spaces, removed, wake: nextRunAt ? { routineId, nextRunAt } : null };
    }),
  );
  for (const spaceId of changed.spaces)
    await bestEffort(
      "daily digest routine change",
      deps.events?.publishSpaceChange?.(spaceId, "routines"),
    );
  if (changed.removed)
    await bestEffort("daily digest old wakeup", deps.jobs.cancel(routineJobKey(changed.removed)));
  // After the commit, like every routine write; a failed enqueue is repaired by the reconciler.
  if (changed.wake)
    await bestEffort(
      "daily digest wakeup",
      deps.jobs.enqueue(routineWakeupJob(changed.wake.routineId, changed.wake.nextRunAt)),
    );
}

interface WakeDeps {
  prisma: PrismaClient;
  jobs: JobPublisher;
  events: Pick<ThreadEvents, "notify" | "publishSpaceChange">;
}

/**
 * Called when a due routine is about to start a run. Returns false for every routine but a
 * digest. A digest takes this occurrence, writes its message when there is something to say,
 * and wakes again at its next time; the message's key keeps a repeated wake from writing twice.
 */
export async function dozoSendDailyDigest(
  deps: WakeDeps,
  routine: {
    id: string;
    spaceId: string;
    userId: string;
    prompt: string;
    crons: string[];
    timezone: string;
  },
  bot: { id: string },
  thread: { id: string },
  scheduledAt: Date,
): Promise<boolean> {
  // Only a routine that still asks for the digest is looked up: every other wake costs nothing,
  // and one whose prompt was edited in the Routines list runs as the routine it now is.
  if (routine.prompt !== DOZO_DIGEST_ROUTINE_PROMPT) return false;
  const [digest] = await deps.prisma.$queryRaw<Array<{ locale: string | null }>>`
    SELECT u.locale FROM dozo_daily_digest d JOIN "user" u ON u.id = d."userId"
    WHERE d."routineId" = ${routine.id} AND d."userId" = ${routine.userId}`;
  if (!digest) return false;
  const now = new Date();
  const nextRunAt = nextRoutineRunDateAcross(routine.crons, scheduledAt, now, routine.timezone);
  const at = new Date(Math.max(now.getTime(), scheduledAt.getTime()));
  const text = formatDozoDigest(
    await collectDozoDigest(deps.prisma, {
      userId: routine.userId,
      spaceId: routine.spaceId,
      at,
      timeZone: routine.timezone,
      digestRoutineId: routine.id,
    }),
    { locale: digest.locale, timeZone: routine.timezone },
  );
  const done = await deps.prisma.$transaction(async (tx) => {
    if (!(await spaceTakesWork(tx, routine.spaceId))) return null;
    if (text) await lockDozoRoutineChat(tx, routine, thread.id);
    const claimed = await tx.routine.updateMany({
      where: {
        id: routine.id,
        spaceId: routine.spaceId,
        userId: routine.userId,
        botId: bot.id,
        active: true,
        nextRunAt: scheduledAt,
      },
      data: { lastRunAt: now, nextRunAt, ...(nextRunAt ? {} : { active: false }) },
    });
    if (claimed.count !== 1) return null;
    if (!text) return { seq: null };
    const blocks = [{ kind: "text" as const, text }];
    const message = await createThreadMessageInTransaction(tx, {
      threadId: thread.id,
      botId: bot.id,
      role: "bot",
      blocks,
      clientNonce: `dozo-digest:${routine.id}:${scheduledAt.toISOString()}`,
    });
    const event = await appendEventInTransaction(tx, {
      spaceId: routine.spaceId,
      threadId: thread.id,
      botId: bot.id,
      type: "thread.message.created",
      payload: { messageId: message.id, role: "bot", blocks },
    });
    return { seq: event.seq };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
  // Another wake or a save took this occurrence, and scheduled whatever comes next.
  if (!done) return true;
  if (done.seq !== null)
    await bestEffort("daily digest message", deps.events.notify(thread.id, done.seq));
  await bestEffort(
    "daily digest routine change",
    deps.events.publishSpaceChange?.(routine.spaceId, "routines"),
  );
  if (nextRunAt) await deps.jobs.enqueue(routineWakeupJob(routine.id, nextRunAt));
  return true;
}

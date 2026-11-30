import { WAITING_ON_USER_RUN_STATUSES, wallClock, zonedDateTime } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { Prisma } from "@rakazo/db";
import type { DozoDigestContent } from "./dozo-daily-digest-format.js";
import { MAX_LINES } from "./dozo-daily-digest-format.js";

// What a digest says, read from the account's runs and routines.

/** Local midnight of the day `at` falls on in `timeZone`, moved by `days`. */
function localMidnight(at: Date, timeZone: string, days: number): Date {
  const today = wallClock(at, timeZone).slice(0, 10);
  const ymd = today.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(ymd[0], ymd[1] - 1, ymd[2] + days));
  return zonedDateTime(date.toISOString().slice(0, 10), timeZone) ?? new Date(at.getTime());
}

/**
 * The account's own work in one Space: its runs started in the local day before `at` that have finished,
 * its runs waiting for an answer, and its timed routines due from `at` to local midnight.
 */
export async function collectDozoDigest(
  prisma: PrismaClient,
  input: { userId: string; spaceId: string; at: Date; timeZone: string; digestRoutineId: string },
): Promise<DozoDigestContent> {
  const todayStart = localMidnight(input.at, input.timeZone, 0);
  const yesterdayStart = localMidnight(input.at, input.timeZone, -1);
  const tomorrowStart = localMidnight(input.at, input.timeZone, 1);
  const mine = { userId: input.userId, spaceId: input.spaceId };
  const [finished, waiting, routines] = await Promise.all([
    prisma.run.groupBy({
      by: ["botId", "status"],
      where: {
        ...mine,
        status: { in: ["completed", "failed"] },
        createdAt: { gte: yesterdayStart, lt: todayStart },
      },
      _count: { _all: true },
    }),
    prisma.run.groupBy({
      by: ["botId"],
      where: { ...mine, status: { in: [...WAITING_ON_USER_RUN_STATUSES] } },
      _count: { _all: true },
    }),
    prisma.routine.findMany({
      where: {
        ...mine,
        id: { not: input.digestRoutineId },
        active: true,
        watch: { equals: Prisma.DbNull },
        bot: { archivedAt: null },
        nextRunAt: { gte: input.at, lt: tomorrowStart },
      },
      select: { name: true, botId: true, nextRunAt: true },
      orderBy: [{ nextRunAt: "asc" }, { id: "asc" }],
      take: MAX_LINES + 50,
    }),
  ]);
  const botIds = [...new Set([...finished, ...waiting, ...routines].map((row) => row.botId))];
  const bots = botIds.length
    ? await prisma.bot.findMany({
        where: { id: { in: botIds }, spaceId: input.spaceId },
        select: { id: true, name: true },
      })
    : [];
  const names = new Map(bots.map((bot) => [bot.id, bot.name]));
  const yesterday = new Map<string, { bot: string; done: number; failed: number }>();
  for (const row of finished) {
    const bot = names.get(row.botId);
    if (!bot) continue;
    const entry = yesterday.get(row.botId) ?? { bot, done: 0, failed: 0 };
    if (row.status === "completed") entry.done += row._count._all;
    else entry.failed += row._count._all;
    yesterday.set(row.botId, entry);
  }
  return {
    yesterday: [...yesterday.values()].sort((a, b) => b.done + b.failed - (a.done + a.failed)),
    waiting: waiting
      .flatMap((row) => {
        const bot = names.get(row.botId);
        return bot ? [{ bot, count: row._count._all }] : [];
      })
      .sort((a, b) => b.count - a.count),
    today: routines.flatMap((row) => {
      const bot = names.get(row.botId);
      return bot && row.nextRunAt ? [{ at: row.nextRunAt, bot, name: row.name }] : [];
    }),
  };
}

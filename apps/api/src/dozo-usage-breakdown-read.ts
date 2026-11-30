import { isValidTimeZone } from "@rakazo/contracts";

// The reads of the usage breakdown: the database's usage records as cells, per model and bot,
// per day and per person.

/** The one thing these reads ask of the database client: a raw query they can await. */
export type RawReader = {
  $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
};

/**
 * The caller's usage records summed per model, bot and routine at once, so one read serves every
 * grouping. A routine is the one that started the record's top-level run. Counts say how many
 * records carried each figure, so a group's total can read as unknown when one lacks it.
 */
export type UsageCell = {
  provider: string;
  model: string;
  botId: string | null;
  botName: string | null;
  deletedBotName: string | null;
  routineId: string | null;
  routineName: string | null;
  routineBotName: string | null;
  routineUnknown: boolean;
  calls: number;
  inputCount: number;
  inputTokens: number;
  outputCount: number;
  outputTokens: number;
  totalCount: number;
  totalTokens: number;
  costCount: number;
  costUsd: number;
  /** Set on the cells of the `day` reader: the account-zone day, `YYYY-MM-DD`. */
  day?: string;
  /** Set on the cells of the `person` reader. */
  userId?: string;
  userName?: string | null;
  userEmail?: string | null;
};

/**
 * Reads the cells. Usage rows keep a deleted bot's id (its name stays in `bot_deletions`) and
 * outlive their runs, so every join is a LEFT JOIN. A run started by a routine since deleted, or
 * a run that is gone, cannot say whether a routine spent it: that is unknown, not "no routine".
 */
export async function readUsageCells(
  prisma: RawReader,
  member: { spaceId: string; userId: string },
): Promise<UsageCell[]> {
  return prisma.$queryRaw<UsageCell[]>`
    SELECT u.provider, u.model, u."botId", b.name AS "botName", d.name AS "deletedBotName",
      ro.id AS "routineId", ro.name AS "routineName", rb.name AS "routineBotName",
      (coalesce(u."parentRunId", u."runId") IS NOT NULL AND r.id IS NULL)
        OR (r.trigger = 'routine' AND ro.id IS NULL) AS "routineUnknown",
      count(*)::int AS calls,
      count(u."inputTokens")::int AS "inputCount",
      coalesce(sum(u."inputTokens"), 0)::float8 AS "inputTokens",
      count(u."outputTokens")::int AS "outputCount",
      coalesce(sum(u."outputTokens"), 0)::float8 AS "outputTokens",
      count(u."totalTokens")::int AS "totalCount",
      coalesce(sum(u."totalTokens"), 0)::float8 AS "totalTokens",
      count(u."costUsd")::int AS "costCount",
      coalesce(sum(u."costUsd"), 0)::float8 AS "costUsd"
    FROM usage_records u
    LEFT JOIN bots b ON b.id = u."botId"
    LEFT JOIN bot_deletions d ON d.id = u."botId"
    LEFT JOIN runs r ON r.id = coalesce(u."parentRunId", u."runId")
    LEFT JOIN routines ro ON ro.id = r."routineId"
    LEFT JOIN bots rb ON rb.id = ro."botId"
    WHERE u."spaceId" = ${member.spaceId} AND u."userId" = ${member.userId}
    GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9`;
}

/** How many days the `day` grouping reads, today included. */
export const USAGE_DAYS = 30;

/** `YYYY-MM-DD` of an instant in a time zone, whatever zone the server or database runs in. */
function dayIn(timeZone: string, at: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

/**
 * The first day shown, and an instant a safe margin before it so the query can use the table's
 * time index before the exact day test (a zone is at most a day away from UTC).
 */
export function usageDayWindow(timeZone: string, now: Date): { firstDay: string; since: Date } {
  const ymd = dayIn(timeZone, now).split("-").map(Number) as [number, number, number];
  const first = new Date(Date.UTC(ymd[0], ymd[1] - 1, ymd[2] - (USAGE_DAYS - 1)));
  return {
    firstDay: first.toISOString().slice(0, 10),
    since: new Date(first.getTime() - 2 * 86_400_000),
  };
}

const NO_CELL: UsageCell = {
  provider: "",
  model: "",
  botId: null,
  botName: null,
  deletedBotName: null,
  routineId: null,
  routineName: null,
  routineBotName: null,
  routineUnknown: false,
  calls: 0,
  inputCount: 0,
  inputTokens: 0,
  outputCount: 0,
  outputTokens: 0,
  totalCount: 0,
  totalTokens: 0,
  costCount: 0,
  costUsd: 0,
};

/**
 * A zone both JavaScript and the database know, else UTC: a name only one of them accepts would
 * fail the whole query, and the person would see no usage at all.
 */
async function knownZone(prisma: RawReader, name: string): Promise<string> {
  if (!isValidTimeZone(name)) return "UTC";
  const known = await prisma.$queryRaw<Array<{ name: string }>>`
    SELECT name FROM pg_timezone_names WHERE name = ${name}::text`;
  return known.length > 0 ? name : "UTC";
}

/**
 * The caller's records per day of `timeZone` over the last `USAGE_DAYS` days. `createdAt` is a
 * `timestamp` holding UTC, so the day is cut from `createdAt AT TIME ZONE 'UTC' AT TIME ZONE zone`
 * and reads the same whatever zone the database session runs in.
 */
export async function readDayCells(
  prisma: RawReader,
  member: { spaceId: string; userId: string },
  accountZone: string,
  now = new Date(),
): Promise<UsageCell[]> {
  const timeZone = await knownZone(prisma, accountZone);
  const { firstDay, since } = usageDayWindow(timeZone, now);
  const rows = await prisma.$queryRaw<Array<Partial<UsageCell>>>`
    SELECT day, count(*)::int AS calls,
      count("inputTokens")::int AS "inputCount",
      coalesce(sum("inputTokens"), 0)::float8 AS "inputTokens",
      count("outputTokens")::int AS "outputCount",
      coalesce(sum("outputTokens"), 0)::float8 AS "outputTokens",
      count("totalTokens")::int AS "totalCount",
      coalesce(sum("totalTokens"), 0)::float8 AS "totalTokens",
      count("costUsd")::int AS "costCount",
      coalesce(sum("costUsd"), 0)::float8 AS "costUsd"
    FROM (
      SELECT to_char((u."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}::text,
        'YYYY-MM-DD') AS day, u."inputTokens", u."outputTokens", u."totalTokens", u."costUsd"
      FROM usage_records u
      WHERE u."spaceId" = ${member.spaceId} AND u."userId" = ${member.userId}
        AND u."createdAt" >= (${since.toISOString()}::timestamptz AT TIME ZONE 'UTC')
    ) days
    WHERE day >= ${firstDay}
    GROUP BY day`;
  return rows.map((row) => ({ ...NO_CELL, ...row }));
}

/**
 * Every member's records in the Space, per person. The caller must already be the Space's owner:
 * this reads other people's spend.
 */
export async function readPersonCells(prisma: RawReader, spaceId: string): Promise<UsageCell[]> {
  const rows = await prisma.$queryRaw<Array<Partial<UsageCell>>>`
    SELECT u."userId", usr.name AS "userName", usr.email AS "userEmail",
      count(*)::int AS calls,
      count(u."inputTokens")::int AS "inputCount",
      coalesce(sum(u."inputTokens"), 0)::float8 AS "inputTokens",
      count(u."outputTokens")::int AS "outputCount",
      coalesce(sum(u."outputTokens"), 0)::float8 AS "outputTokens",
      count(u."totalTokens")::int AS "totalCount",
      coalesce(sum(u."totalTokens"), 0)::float8 AS "totalTokens",
      count(u."costUsd")::int AS "costCount",
      coalesce(sum(u."costUsd"), 0)::float8 AS "costUsd"
    FROM usage_records u
    LEFT JOIN "user" usr ON usr.id = u."userId"
    WHERE u."spaceId" = ${spaceId}
    GROUP BY 1, 2, 3`;
  return rows.map((row) => ({ ...NO_CELL, ...row }));
}

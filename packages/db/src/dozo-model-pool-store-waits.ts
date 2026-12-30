/**
 * The fork's runs that wait for a subscription account to open again (`dozo_run_account_waits`):
 * queueing a run, reading and ending the waits, and the chat lock a parked run takes.
 */

import type { PrismaClient } from "./database/client.js";
import { Prisma } from "./database/client.js";
import { lockRows } from "./database/row-locks.js";
import { THREAD_LOCK_TRANSACTION_OPTIONS } from "./database/transaction-retry.js";
import type { Db } from "./dozo-model-pool-store-db.js";

type WaitDb = Pick<PrismaClient, "$transaction">;

/**
 * A message for the bot in the chat that no run has read yet: sent to this run while it worked,
 * or held for the next run, whoever sent it.
 */
async function unreadSteering(
  tx: Prisma.TransactionClient,
  run: { botId: string; threadId: string },
): Promise<boolean> {
  const found = await tx.steeringMessage.findFirst({
    where: { botId: run.botId, claimedAt: null, message: { threadId: run.threadId } },
    select: { id: true },
  });
  return found !== null;
}

/** A wait that began this long before its planned end was cut short: a new one starts. */
const WAIT_CUT_SHORT_MS = 60_000;

/**
 * Queues a running run, held by `lease`, to start again at the time `plan` gives, and records that
 * it waits for an account. `plan` receives when the run began waiting: now, or for a run that woke
 * on time from an earlier wait, when that one began. A run woken early (a new message, a changed
 * model) begins a new wait. Nothing changes when `plan` gives no time or the lease is gone; the
 * answer is then undefined. The run row's wake time is what starts it again: the claim that takes
 * it is the fenced one every queued run goes through, so two processes start it once. A run whose
 * chat holds a message for the bot that no run has read is not queued: it fails as before, and
 * that message gets a run at once. The chat's lock is held, so a message sent meanwhile either is seen
 * here or finds the run queued, which starts it at once.
 */
export async function queueRunForAccount(
  db: WaitDb,
  run: { id: string; spaceId: string; userId: string; threadId: string; botId: string },
  lease: { workerId: string; fence: number },
  now: Date,
  plan: (since: Date) => { wakeAt: Date; known: boolean } | undefined,
): Promise<{ wakeAt: Date; since: Date } | undefined> {
  return db.$transaction(async (tx) => {
    await lockRows(tx, { threads: run.threadId });
    if (await unreadSteering(tx, run)) return undefined;
    const [earlier] = await tx.$queryRaw<Array<{ since: Date; opensAt: Date }>>`
      SELECT "since" AT TIME ZONE 'UTC' AS "since", "opensAt" AT TIME ZONE 'UTC' AS "opensAt"
      FROM "dozo_run_account_waits" WHERE "runId" = ${run.id} FOR UPDATE`;
    const since =
      earlier && new Date(earlier.opensAt).getTime() <= now.getTime() + WAIT_CUT_SHORT_MS
        ? new Date(earlier.since)
        : now;
    const planned = plan(since);
    if (!planned) return undefined;
    const queued = await tx.run.updateMany({
      where: { id: run.id, status: "running", leaseOwner: lease.workerId, leaseFence: lease.fence },
      data: {
        status: "queued",
        error: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        wakeAt: planned.wakeAt,
      },
    });
    if (queued.count !== 1) return undefined;
    await tx.$executeRaw`
      INSERT INTO "dozo_run_account_waits"
        ("runId", "spaceId", "userId", "since", "opensAt", "resetKnown")
      VALUES (${run.id}, ${run.spaceId}, ${run.userId}, ${since.toISOString()}::timestamptz,
        ${planned.wakeAt.toISOString()}::timestamptz, ${planned.known})
      ON CONFLICT ("runId") DO UPDATE SET "since" = EXCLUDED."since",
        "opensAt" = EXCLUDED."opensAt", "resetKnown" = EXCLUDED."resetKnown"`;
    return { wakeAt: planned.wakeAt, since };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/**
 * Of `runIds`, those queued to wait for an account at `now`, with when they start again. A run
 * that already started again, or whose wake time was moved to now, waits for nothing.
 */
export async function readAccountWaits(
  db: Db,
  runIds: readonly string[],
  now: Date,
): Promise<Map<string, Date>> {
  if (!runIds.length) return new Map();
  const rows = await db.$queryRaw<Array<{ runId: string; opensAt: Date }>>`
    SELECT w."runId", w."opensAt" AT TIME ZONE 'UTC' AS "opensAt"
    FROM "dozo_run_account_waits" w
    JOIN "runs" r ON r."id" = w."runId"
    WHERE w."runId" = ANY(${[...runIds]}::text[]) AND r."status" = 'queued'
      AND r."wakeAt" = w."opensAt" AT TIME ZONE 'UTC'
      AND r."wakeAt" > ${now.toISOString()}::timestamptz AT TIME ZONE 'UTC'`;
  return new Map(rows.map((row) => [row.runId, new Date(row.opensAt)]));
}

/**
 * Moves the wake time of the person's runs that wait for an account to `now` (they changed their
 * model), for the caller to start them at once. The runs, with their Spaces.
 */
export async function endAccountWaits(
  db: Db,
  userId: string,
  now: Date,
): Promise<Array<{ id: string; spaceId: string }>> {
  // runs."wakeAt" and "updatedAt" are timestamps without a zone, in UTC.
  const at = Prisma.sql`${now.toISOString()}::timestamptz AT TIME ZONE 'UTC'`;
  return db.$queryRaw<Array<{ id: string; spaceId: string }>>`
    UPDATE "runs" r SET "wakeAt" = ${at}, "updatedAt" = ${at}
    FROM "dozo_run_account_waits" w
    WHERE w."runId" = r."id" AND w."userId" = ${userId} AND r."status" = 'queued'
      AND r."wakeAt" = w."opensAt" AT TIME ZONE 'UTC' AND r."wakeAt" > ${at}
    RETURNING r."id", r."spaceId"`;
}

/** A run that waits for an account: queued with the wake time its wait row names. */
const PARKED = Prisma.sql`r."status" = 'queued' AND r."wakeAt" = w."opensAt" AT TIME ZONE 'UTC'`;

/**
 * The bot's runs that wait for an account and are not due at `now`: they hold no chat while they
 * wait. One that is due holds it, as any run about to start does.
 */
export async function readParkedRunIds(db: Db, botId: string, now: Date): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ runId: string }>>`
    SELECT w."runId" FROM "dozo_run_account_waits" w JOIN "runs" r ON r."id" = w."runId"
    WHERE r."botId" = ${botId} AND ${PARKED}
      AND r."wakeAt" > ${now.toISOString()}::timestamptz AT TIME ZONE 'UTC'`;
  return rows.map((row) => row.runId);
}

/** Takes the lock of the run's chat, as sending a message does, before the run's own row. */
export async function lockRunChat(db: Db, runId: string): Promise<void> {
  await db.$queryRaw`
    SELECT "id" FROM "threads"
    WHERE "id" = (SELECT "threadId" FROM "runs" WHERE "id" = ${runId}) FOR UPDATE`;
}

/**
 * When the run waited for an account, is due at `now`, and another run of its bot works in its chat
 * under a live lease (a routine or another bot's message that started meanwhile), moves its wait to
 * `until`, so the two never answer at once. Past seven days of waiting too: the hold lasts only as
 * long as that run's lease, and the run then fails as before if its accounts are still out
 * (`accountWaitUntil`). Its Space when it moved; nothing otherwise. Call it holding the chat's lock
 * (`lockRunChat`).
 */
export async function holdParkedRunForChat(
  db: Db,
  runId: string,
  now: Date,
  until: Date,
): Promise<{ spaceId: string } | undefined> {
  const at = until.toISOString();
  const nowUtc = Prisma.sql`${now.toISOString()}::timestamptz AT TIME ZONE 'UTC'`;
  const [moved] = await db.$queryRaw<Array<{ spaceId: string }>>`
    WITH parked AS (
      SELECT r."id" FROM "runs" r JOIN "dozo_run_account_waits" w ON w."runId" = r."id"
      WHERE r."id" = ${runId} AND ${PARKED} AND r."wakeAt" <= ${nowUtc}
        AND EXISTS (
          SELECT 1 FROM "runs" o
          WHERE o."threadId" = r."threadId" AND o."botId" = r."botId" AND o."id" <> r."id"
            AND o."status" IN ('leased', 'running') AND o."leaseExpiresAt" > ${nowUtc}
        )
    ), moved AS (
      UPDATE "runs" SET "wakeAt" = ${at}::timestamptz AT TIME ZONE 'UTC',
        "updatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
      WHERE "id" IN (SELECT "id" FROM parked)
      RETURNING "id", "spaceId"
    ), waits AS (
      UPDATE "dozo_run_account_waits" SET "opensAt" = ${at}::timestamptz
      WHERE "runId" IN (SELECT "id" FROM moved)
    )
    SELECT "spaceId" FROM moved`;
  if (moved !== undefined && typeof moved.spaceId !== "string")
    throw new Error("A held run's chat answered no Space.");
  return moved;
}

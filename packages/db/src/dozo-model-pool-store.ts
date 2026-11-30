import type { PoolCooldownReason } from "@rakazo/core";
import type { PrismaClient } from "./database/client.js";
import { Prisma } from "./database/client.js";
import { THREAD_LOCK_TRANSACTION_OPTIONS } from "./database/transaction-retry.js";

/**
 * The fork's model pool tables (migration `20261231130000_dozo_model_pool`): which of a person's
 * connections are pooled, and until when one that ran out rests. Every read and write is scoped to
 * the connection's owner, so row security and the composite key agree.
 */

type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;

/**
 * The end of a rest being recorded over the one before it. A key refused again on the same
 * secret after its last rest ended, within a day of that, rests twice as long as last time, up to
 * seven days: one refusal that was a provider's mistake costs minutes, a key that stays refused soon
 * costs nothing. Any other rest ends when its caller says.
 */
/**
 * A refusal while the same key's rest still lasts changes nothing: not its end, not when it was
 * seen. A run that keeps its model (a routine's) or has no backup to start on, or two runs that end
 * together, are refused while it rests, and only a refusal after it ended makes the next one longer.
 */
const NOT_WHILE_REFUSED = Prisma.sql`NOT (
    EXCLUDED."reason" = 'rejected'
    AND "dozo_model_connection_cooldowns"."reason" = 'rejected'
    AND "dozo_model_connection_cooldowns"."secretId" = EXCLUDED."secretId"
    AND "dozo_model_connection_cooldowns"."resetsAt" > EXCLUDED."observedAt"
  )`;

const REFUSED_AGAIN = Prisma.sql`CASE
  WHEN EXCLUDED."reason" = 'rejected'
    AND "dozo_model_connection_cooldowns"."reason" = 'rejected'
    AND "dozo_model_connection_cooldowns"."secretId" = EXCLUDED."secretId"
    AND "dozo_model_connection_cooldowns"."resetsAt" <= EXCLUDED."observedAt"
    AND "dozo_model_connection_cooldowns"."resetsAt" > EXCLUDED."observedAt" - interval '24 hours'
  THEN GREATEST(
    EXCLUDED."resetsAt",
    LEAST(
      EXCLUDED."observedAt" + 2 * ("dozo_model_connection_cooldowns"."resetsAt"
        - "dozo_model_connection_cooldowns"."observedAt"),
      EXCLUDED."observedAt" + interval '168 hours'
    )
  )
  ELSE EXCLUDED."resetsAt"
END`;

export interface StoredPoolMember {
  credentialId: string;
  /** The end of the latest rest for this model or the whole connection; may be in the past. */
  resetsAt: Date | null;
}

/** Adds a connection to its owner's pool, or takes it out. False when the connection is not theirs. */
export async function setModelPoolMember(
  db: Db,
  owner: { userId: string; credentialId: string },
  pooled: boolean,
): Promise<boolean> {
  if (!pooled) {
    await db.$executeRaw`
      DELETE FROM "dozo_model_pool_members"
      WHERE "credentialId" = ${owner.credentialId} AND "userId" = ${owner.userId}`;
    return true;
  }
  const added = await db.$executeRaw`
    INSERT INTO "dozo_model_pool_members" ("credentialId", "userId")
    SELECT c."id", c."userId" FROM "user_model_credentials" c
    WHERE c."id" = ${owner.credentialId} AND c."userId" = ${owner.userId}
    ON CONFLICT ("credentialId") DO NOTHING`;
  if (added) return true;
  const [row] = await db.$queryRaw<Array<{ found: boolean }>>`
    SELECT EXISTS (
      SELECT 1 FROM "dozo_model_pool_members"
      WHERE "credentialId" = ${owner.credentialId} AND "userId" = ${owner.userId}
    ) AS found`;
  return Boolean(row?.found);
}

/**
 * The current holder of each connection a rest may belong to: its subscription account, when the
 * caller knows one (see `holder` on a rest), else nothing beyond its secret.
 */
export type PoolAccounts = ReadonlyMap<string, string>;

/** `credentialIds` paired with their accounts, '' for none, for an `unnest` join. */
function accountColumns(credentialIds: readonly string[], accounts?: PoolAccounts) {
  return { ids: [...credentialIds], keys: credentialIds.map((id) => accounts?.get(id) ?? "") };
}

/**
 * The latest rest of each of `credentialIds` (the person's own connections), for `modelId` or the
 * whole connection, or with no `modelId` for any model, as settings show it. A connection never
 * rested has `resetsAt` null. A rest belongs to the secret the connection had when it ran out, so
 * saving a new key ends it; one recorded for a subscription account (`holder`) belongs to that
 * account instead, which a token refresh or a new sign-in with the same account keeps.
 */
export async function readConnectionRests(
  db: Db,
  scope: {
    userId: string;
    credentialIds: readonly string[];
    modelId?: string;
    accounts?: PoolAccounts;
  },
): Promise<StoredPoolMember[]> {
  if (!scope.credentialIds.length) return [];
  const { ids, keys } = accountColumns(scope.credentialIds, scope.accounts);
  const model =
    scope.modelId === undefined
      ? Prisma.empty
      : Prisma.sql`AND cd."modelId" IN ('', ${scope.modelId})`;
  return db.$queryRaw<StoredPoolMember[]>`
    SELECT c."id" AS "credentialId", max(cd."resetsAt") AT TIME ZONE 'UTC' AS "resetsAt"
    FROM "user_model_credentials" c
    JOIN unnest(${ids}::text[], ${keys}::text[]) AS a("id", "account") ON a."id" = c."id"
    LEFT JOIN "dozo_model_connection_cooldowns" cd
      ON cd."credentialId" = c."id" ${model}
      AND (cd."holder" IS NULL AND cd."secretId" = c."secretId" OR cd."holder" = a."account")
    WHERE c."userId" = ${scope.userId}
    GROUP BY c."id"`;
}

/**
 * Records that a model, or a whole connection, ran out on one of the person's own connections, in
 * a pool or not, so later runs start past it until it opens again: one rest per connection and
 * model, the newest observation winning.
 */
export async function recordModelRest(
  db: Db,
  rest: {
    userId: string;
    credentialId: string;
    /** Null when the whole connection rests (a refused key). */
    modelId: string | null;
    reason: PoolCooldownReason;
    resetsAt: Date;
    observedAt: Date;
    /** The subscription account the rest belongs to; absent: the connection's current secret. */
    holder?: string;
  },
): Promise<boolean> {
  // Rests that ended over a day ago say nothing any more, not even to a refused key's next
  // rest: the person's go when they get a new one, so rows do not pile up.
  await db.$executeRaw`
    DELETE FROM "dozo_model_connection_cooldowns"
    WHERE "userId" = ${rest.userId}
      AND "resetsAt" < ${rest.observedAt.toISOString()}::timestamptz - interval '24 hours'`;
  const written = await db.$executeRaw`
    INSERT INTO "dozo_model_connection_cooldowns"
      ("credentialId", "userId", "modelId", "secretId", "holder", "reason", "resetsAt", "observedAt")
    SELECT c."id", c."userId", ${rest.modelId ?? ""}, c."secretId", ${rest.holder ?? null},
      ${rest.reason},
      ${rest.resetsAt.toISOString()}::timestamptz, ${rest.observedAt.toISOString()}::timestamptz
    FROM "user_model_credentials" c
    WHERE c."id" = ${rest.credentialId} AND c."userId" = ${rest.userId}
    ON CONFLICT ("credentialId", "modelId") DO UPDATE SET
      "secretId" = EXCLUDED."secretId",
      "holder" = EXCLUDED."holder",
      "reason" = EXCLUDED."reason",
      "resetsAt" = ${REFUSED_AGAIN},
      "observedAt" = EXCLUDED."observedAt"
    WHERE "dozo_model_connection_cooldowns"."observedAt" <= EXCLUDED."observedAt"
      AND ${NOT_WHILE_REFUSED}`;
  return written > 0;
}

/**
 * The person's rests that have not ended at `now`: each model, or with modelId '' each whole
 * connection, recorded while the connection had the secret it has now, with its latest end. One
 * read per run start, on the table's index of a person's rests by their end.
 */
export async function readActiveModelRests(
  db: Db,
  userId: string,
  now: Date,
): Promise<Array<{ credentialId: string; modelId: string; resetsAt: Date }>> {
  return db.$queryRaw`
    SELECT cd."credentialId", cd."modelId", max(cd."resetsAt") AT TIME ZONE 'UTC' AS "resetsAt"
    FROM "dozo_model_connection_cooldowns" cd
    JOIN "user_model_credentials" c ON c."id" = cd."credentialId" AND c."userId" = cd."userId"
    WHERE cd."userId" = ${userId} AND cd."resetsAt" > ${now.toISOString()}::timestamptz
      AND cd."secretId" = c."secretId"
    GROUP BY cd."credentialId", cd."modelId"`;
}

/**
 * Ends every rest of a model on the person's connections of its provider, and of those whole
 * connections: they picked it again, so it is tried at once. `providers` names the stored ids
 * the provider's connections may carry.
 */
export async function endModelRests(
  db: Db,
  scope: { userId: string; providers: readonly string[]; modelId: string },
): Promise<number> {
  return db.$executeRaw`
    DELETE FROM "dozo_model_connection_cooldowns" cd
    USING "user_model_credentials" c
    WHERE cd."credentialId" = c."id" AND cd."userId" = c."userId"
      AND c."userId" = ${scope.userId} AND c."provider" = ANY(${[...scope.providers]}::text[])
      AND cd."modelId" IN ('', ${scope.modelId})`;
}

/**
 * The providers (canonical ids) whose pool the person turned off. A pool is on by default where
 * they have two or more connections of a provider.
 */
export async function modelPoolsTurnedOff(db: Db, userId: string): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ provider: string }>>`
    SELECT "provider" FROM "dozo_model_pool_off" WHERE "userId" = ${userId}`;
  return rows.map((row) => row.provider);
}

/** Keeps the pool of `provider` off for the person, or forgets that they turned it off. */
export async function setModelPoolTurnedOff(
  db: Db,
  owner: { userId: string; provider: string },
  off: boolean,
): Promise<void> {
  if (off)
    await db.$executeRaw`
      INSERT INTO "dozo_model_pool_off" ("userId", "provider")
      VALUES (${owner.userId}, ${owner.provider})
      ON CONFLICT ("userId", "provider") DO NOTHING`;
  else
    await db.$executeRaw`
      DELETE FROM "dozo_model_pool_off"
      WHERE "userId" = ${owner.userId} AND "provider" = ${owner.provider}`;
}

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
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${run.threadId} FOR UPDATE`;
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

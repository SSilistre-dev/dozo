import type { PoolCooldownReason } from "@rakazo/core";
import type { PrismaClient } from "./database/client.js";
import { Prisma } from "./database/client.js";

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
 * Which of `credentialIds` are pooled, each with its latest rest for `modelId`. A rest belongs to
 * the secret the connection had when it ran out, so saving a new key ends it; one recorded for a
 * subscription account (`holder`) belongs to that account instead, which a token refresh or a new
 * sign-in with the same account keeps.
 */
export async function readModelPool(
  db: Db,
  scope: {
    userId: string;
    credentialIds: readonly string[];
    modelId: string;
    accounts?: PoolAccounts;
  },
): Promise<StoredPoolMember[]> {
  if (!scope.credentialIds.length) return [];
  const { ids, keys } = accountColumns(scope.credentialIds, scope.accounts);
  return db.$queryRaw<StoredPoolMember[]>`
    SELECT m."credentialId", max(cd."resetsAt") AT TIME ZONE 'UTC' AS "resetsAt"
    FROM "dozo_model_pool_members" m
    JOIN "user_model_credentials" c ON c."id" = m."credentialId" AND c."userId" = m."userId"
    JOIN unnest(${ids}::text[], ${keys}::text[]) AS a("id", "account") ON a."id" = m."credentialId"
    LEFT JOIN "dozo_model_connection_cooldowns" cd
      ON cd."credentialId" = m."credentialId"
      AND cd."modelId" IN ('', ${scope.modelId})
      AND (cd."holder" IS NULL AND cd."secretId" = c."secretId" OR cd."holder" = a."account")
    WHERE m."userId" = ${scope.userId}
    GROUP BY m."credentialId"`;
}

/**
 * Records that a pooled connection ran out. Nothing is written for a connection that is not pooled.
 * Two runs that see the same failure race safely: the newest observation wins.
 */
export async function recordModelConnectionCooldown(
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
  const written = await db.$executeRaw`
    INSERT INTO "dozo_model_connection_cooldowns"
      ("credentialId", "userId", "modelId", "secretId", "holder", "reason", "resetsAt", "observedAt")
    SELECT m."credentialId", m."userId", ${rest.modelId ?? ""}, c."secretId", ${rest.holder ?? null},
      ${rest.reason}, ${rest.resetsAt.toISOString()}::timestamptz,
      ${rest.observedAt.toISOString()}::timestamptz
    FROM "dozo_model_pool_members" m
    JOIN "user_model_credentials" c ON c."id" = m."credentialId" AND c."userId" = m."userId"
    WHERE m."credentialId" = ${rest.credentialId} AND m."userId" = ${rest.userId}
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
 * Which of `credentialIds` are pooled, each with the end of its latest rest for any model, as
 * settings show it. A rest belongs to its secret or account as in `readModelPool`.
 */
export async function readModelPoolMembers(
  db: Db,
  scope: { userId: string; credentialIds: readonly string[]; accounts?: PoolAccounts },
): Promise<StoredPoolMember[]> {
  if (!scope.credentialIds.length) return [];
  const { ids, keys } = accountColumns(scope.credentialIds, scope.accounts);
  return db.$queryRaw<StoredPoolMember[]>`
    SELECT m."credentialId", max(cd."resetsAt") AT TIME ZONE 'UTC' AS "resetsAt"
    FROM "dozo_model_pool_members" m
    JOIN "user_model_credentials" c ON c."id" = m."credentialId" AND c."userId" = m."userId"
    JOIN unnest(${ids}::text[], ${keys}::text[]) AS a("id", "account") ON a."id" = m."credentialId"
    LEFT JOIN "dozo_model_connection_cooldowns" cd
      ON cd."credentialId" = m."credentialId"
      AND (cd."holder" IS NULL AND cd."secretId" = c."secretId" OR cd."holder" = a."account")
    WHERE m."userId" = ${scope.userId}
    GROUP BY m."credentialId"`;
}

/**
 * Rests outside a pool: a model, or a whole connection, that ran out on any of the person's own
 * connections, so later runs start on their next backup until it opens again. The same table as
 * the pool's: one rest per connection and model, the newest observation winning. Unlike
 * `recordModelConnectionCooldown`, the connection need not be pooled.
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
    SELECT c."id", c."userId", ${rest.modelId ?? ""}, c."secretId", NULL, ${rest.reason},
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
 * Whether the person turned the pool off for `provider` (a canonical provider id). A pool is on by
 * default where they have two or more connections of a provider.
 */
export async function modelPoolTurnedOff(
  db: Db,
  owner: { userId: string; provider: string },
): Promise<boolean> {
  const [row] = await db.$queryRaw<Array<{ off: boolean }>>`
    SELECT EXISTS (
      SELECT 1 FROM "dozo_model_pool_off"
      WHERE "userId" = ${owner.userId} AND "provider" = ${owner.provider}
    ) AS off`;
  return Boolean(row?.off);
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

/**
 * Pools `credentialIds` (the person's connections of `provider` a pool may hold), unless the person
 * turned that provider's pool off. Those already pooled stay as they are. How many it pooled.
 */
export async function joinDefaultModelPool(
  db: Db,
  owner: { userId: string; provider: string; credentialIds: readonly string[] },
): Promise<number> {
  if (owner.credentialIds.length < 2) return 0;
  return db.$executeRaw`
    INSERT INTO "dozo_model_pool_members" ("credentialId", "userId")
    SELECT c."id", c."userId" FROM "user_model_credentials" c
    WHERE c."id" = ANY(${[...owner.credentialIds]}::text[]) AND c."userId" = ${owner.userId}
      AND NOT EXISTS (
        SELECT 1 FROM "dozo_model_pool_off" o
        WHERE o."userId" = ${owner.userId} AND o."provider" = ${owner.provider}
      )
    ON CONFLICT ("credentialId") DO NOTHING`;
}

type WaitDb = Pick<PrismaClient, "$transaction">;

/** A wait that began this long before its planned end was cut short: a new one starts. */
const WAIT_CUT_SHORT_MS = 60_000;

/**
 * Queues a running run, held by `lease`, to start again at the time `plan` gives, and records that
 * it waits for an account. `plan` receives when the run began waiting: now, or for a run that woke
 * on time from an earlier wait, when that one began. A run woken early (a new message, a changed
 * model) begins a new wait. Nothing changes when `plan` gives no time or the lease is gone; the
 * answer is then undefined. The run row's wake time is what starts it again: the claim that takes
 * it is the fenced one every queued run goes through, so two processes start it once.
 */
export async function queueRunForAccount(
  db: WaitDb,
  run: { id: string; spaceId: string; userId: string },
  lease: { workerId: string; fence: number },
  now: Date,
  plan: (since: Date) => { wakeAt: Date; known: boolean } | undefined,
): Promise<{ wakeAt: Date; since: Date } | undefined> {
  return db.$transaction(async (tx) => {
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
  });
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
 * Moves the wake time of the person's runs that wait for an account to `now`, so they start again
 * at once (they changed their model). The runs' own sweep starts a queued run whose time has come.
 * Their ids.
 */
export async function endAccountWaits(db: Db, userId: string, now: Date): Promise<string[]> {
  // runs."wakeAt" and "updatedAt" are timestamps without a zone, in UTC.
  const at = Prisma.sql`${now.toISOString()}::timestamptz AT TIME ZONE 'UTC'`;
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    UPDATE "runs" r SET "wakeAt" = ${at}, "updatedAt" = ${at}
    FROM "dozo_run_account_waits" w
    WHERE w."runId" = r."id" AND w."userId" = ${userId} AND r."status" = 'queued'
      AND r."wakeAt" = w."opensAt" AT TIME ZONE 'UTC' AND r."wakeAt" > ${at}
    RETURNING r."id"`;
  return rows.map((row) => row.id);
}

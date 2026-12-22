/** Loading a run's model pool: which of the person's connections may stand in for each other. */

import { createHash } from "node:crypto";
import { canonicalPiProviderId, DOZO_MODEL_POOL_MAX } from "@rakazo/contracts";
import type { PoolCooldownReason } from "@rakazo/core";
import { poolCooldownUntil, poolOrder } from "@rakazo/core";
import {
  findModelCredentialById,
  modelPoolsTurnedOff,
  personalModelIn,
  readConnectionRests,
  recordModelRest,
} from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { POOLABLE_CONNECTION_KINDS } from "./dozo-model-pool-capabilities.js";
import { parseModelSecret } from "./models/model-secret.js";
import type { ModelCredential } from "./models/model-selection.js";
import { loadStoredModelSecret } from "./models/model-selection.js";
import type { ExecutorDeps } from "./runs/executor/executor-deps.js";
import { modelCredentialAuthKindFromPlaintext } from "./runtime/pi/models/pi-catalog-availability.js";
import { oauthCredentialAccountId } from "./runtime/pi/models/pi-oauth.js";

/**
 * A run's model pool (packages/core/src/dozo-model-pool.ts): the connection it starts on and the
 * other open ones of the same provider it may move to when that one runs out. Without a pooled
 * connection a run has none, and everything here leaves it as it was.
 */
export interface RunModelPool {
  provider: string;
  modelId: string;
  /** The connection the run starts on. */
  credential: NonNullable<ModelCredential>;
  /** The other open connections, in the order the run moves to them. */
  members: string[];
  /** Set when every connection rests: when the first opens again. */
  opensAt?: number;
  /** Rests a connection that ran out, until the provider's reset or the default time. */
  recordOut(
    connectionId: string,
    modelId: string,
    reason: PoolCooldownReason,
    providerResetAt?: number,
  ): Promise<unknown>;
}

export type PoolDeps = Pick<ExecutorDeps, "prisma" | "secretStore">;
/** `spaceId` is the run's own: its organization decides whether personal connections may be used. */
type PoolRun = { userId: string; spaceId: string; modelPinned: boolean };
type SelectedModel = {
  provider?: string | null;
  id?: string | null;
  credential: ModelCredential;
};

/**
 * The pool of the run's selected connection, read once when the run starts. None for a pinned run
 * (it keeps the connection it asked for), the deployment's model, or a connection not pooled. A
 * pool that cannot be read is none either: the run starts on its chosen connection as before.
 */
export async function loadRunModelPool(
  deps: PoolDeps,
  run: PoolRun,
  selected: SelectedModel,
  now = Date.now(),
): Promise<RunModelPool | undefined> {
  const { credential, provider, id: modelId } = selected;
  if (run.modelPinned || !credential || !provider || !modelId) return undefined;
  return bestEffort(
    "model pool read",
    readRunModelPool(deps, run, { credential, provider, modelId }, now),
  );
}

async function readRunModelPool(
  deps: PoolDeps,
  run: PoolRun,
  selected: { credential: NonNullable<ModelCredential>; provider: string; modelId: string },
  now: number,
): Promise<RunModelPool | undefined> {
  const { credential, provider, modelId } = selected;
  const { prisma } = deps;
  // On by default for two or more connections of a provider, until the person turns it off
  // (dozo-model-pool-settings.ts). Reading it writes nothing.
  if ((await modelPoolsTurnedOff(prisma, run.userId)).includes(canonicalPiProviderId(provider)))
    return undefined;
  const connections = await prisma.userModelCredential.findMany({
    where: personalModelIn(run, provider),
    select: { id: true, secretId: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (connections.length < 2) return undefined;
  const found = await livePoolConnections(deps, run.userId, connections);
  // The first five a pool may hold, as settings offer them; a chosen one past those is no pool's.
  const live = found.live.slice(0, DOZO_MODEL_POOL_MAX);
  const accounts = found.accounts;
  if (found.live.includes(credential.id) && !live.includes(credential.id)) return undefined;
  const rests = new Map(
    (
      await readConnectionRests(prisma, {
        userId: run.userId,
        credentialIds: live,
        modelId,
        accounts,
      })
    ).map((row) => [row.credentialId, row.resetsAt?.getTime() ?? undefined]),
  );
  const members = live.map((id) => ({ id, resetsAt: rests.get(id) }));
  // A pool needs another connection to hand over to. The chosen one may be out of it (a sign-in
  // that must be made again): then the run starts on the pool's first open connection.
  const chosenLive = live.includes(credential.id);
  if (members.length < (chosenLive ? 2 : 1)) return undefined;
  const { order, opensAt } = poolOrder({ members, preferred: credential.id, now });
  const startId = order[0] ?? credential.id;
  const start =
    startId === credential.id
      ? credential
      : ((await findModelCredentialById(prisma, run, startId, provider)) ?? credential);
  if (start.id !== credential.id)
    getLogger().info("model.pool.moved", { "model.provider": provider, "model.id": modelId });
  return {
    provider,
    modelId,
    credential: start,
    // Every connection rests: the run tries the one that opens first, and moves to no other.
    members: opensAt === undefined ? order.filter((member) => member !== start.id) : [],
    ...(opensAt === undefined ? {} : { opensAt }),
    recordOut: (connectionId, failedModelId, reason, providerResetAt) => {
      const observedAt = Date.now();
      // A subscription that ran out rests for its account; a refused sign-in ends with a new one.
      const holder = reason === "exhausted" ? accounts.get(connectionId) : undefined;
      return recordModelRest(prisma, {
        userId: run.userId,
        credentialId: connectionId,
        modelId: reason === "rejected" ? null : failedModelId,
        reason,
        ...(holder ? { holder } : {}),
        resetsAt: new Date(poolCooldownUntil(observedAt, providerResetAt, reason)),
        observedAt: new Date(observedAt),
      });
    },
  };
}

/**
 * A stored connection as a pool sees it: absent when it may not join (its kind, a secret that
 * cannot be read, a sign-in that must be made again). `account` stands for a subscription
 * sign-in's account, a digest of the provider's account id, when the provider gives one.
 */
async function poolConnection(
  deps: PoolDeps,
  userId: string,
  secretId: string,
): Promise<{ account?: string } | undefined> {
  const secret = await loadStoredModelSecret(deps.prisma, deps.secretStore, userId, secretId);
  if (secret.status !== "loaded") return undefined;
  try {
    if (!POOLABLE_CONNECTION_KINDS[modelCredentialAuthKindFromPlaintext(secret.plaintext)])
      return undefined;
    const parsed = parseModelSecret(secret.plaintext);
    if (parsed.kind !== "oauth") return {};
    if (parsed.reconnectRequired) return undefined;
    const accountId = oauthCredentialAccountId(parsed.credential);
    if (!accountId) return {};
    return {
      account: `account:${createHash("sha256").update(accountId).digest("hex").slice(0, 32)}`,
    };
  } catch {
    return undefined;
  }
}

/**
 * The connections, in the order given, that may stand in for each other: each one a pool may hold,
 * and of two signed in to the same account only the first, so one subscription is never two
 * members. With the accounts of those that have one.
 */
export async function livePoolConnections(
  deps: PoolDeps,
  userId: string,
  connections: readonly { id: string; secretId: string }[],
): Promise<{ live: string[]; accounts: Map<string, string> }> {
  const live: string[] = [];
  const accounts = new Map<string, string>();
  const seen = new Set<string>();
  for (const connection of connections) {
    const member = await poolConnection(deps, userId, connection.secretId);
    if (!member || (member.account && seen.has(member.account))) continue;
    live.push(connection.id);
    if (member.account) {
      seen.add(member.account);
      accounts.set(connection.id, member.account);
    }
  }
  return { live, accounts };
}

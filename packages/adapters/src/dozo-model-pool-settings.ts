import type { DozoModelPool } from "@rakazo/contracts";
import { canonicalPiProviderId, DOZO_MODEL_POOL_MAX } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import {
  modelPoolsTurnedOff,
  readConnectionRests,
  setModelPoolMember,
  setModelPoolTurnedOff,
} from "@rakazo/db";
import type { PoolDeps } from "./dozo-model-pool.js";
import { livePoolConnections } from "./dozo-model-pool.js";

/**
 * The model pool as settings show and change it: one switch per provider, offered where two or
 * more of the person's connections of that provider may join a pool, the first five added. It is
 * on until the person turns it off, which is kept; reading it writes nothing.
 */

type Offer = {
  provider: string;
  offered: string[];
  others: string[];
  accounts: Map<string, string>;
};

/**
 * Each provider's connections: the ones a pool may hold, in the order added, at most five and one
 * per subscription account, with their accounts; and the rest.
 */
async function poolOffers(deps: PoolDeps, userId: string): Promise<Offer[]> {
  const connections = await deps.prisma.userModelCredential.findMany({
    where: { userId },
    select: { id: true, provider: true, secretId: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const byProvider = new Map<string, typeof connections>();
  for (const connection of connections) {
    const provider = canonicalPiProviderId(connection.provider);
    byProvider.set(provider, [...(byProvider.get(provider) ?? []), connection]);
  }
  const offers: Offer[] = [];
  for (const [provider, own] of byProvider) {
    const { live, accounts } = await livePoolConnections(deps, userId, own);
    const offered = live.slice(0, DOZO_MODEL_POOL_MAX);
    const others = own.map((connection) => connection.id).filter((id) => !offered.includes(id));
    offers.push({ provider, offered, others, accounts });
  }
  return offers;
}

async function readPool(deps: PoolDeps, userId: string, offers: Offer[], now: number) {
  const shown = offers.filter((offer) => offer.offered.length >= 2);
  const off = new Set(await modelPoolsTurnedOff(deps.prisma, userId));
  const rows = await readConnectionRests(deps.prisma, {
    userId,
    credentialIds: shown.flatMap((offer) => offer.offered),
    accounts: new Map(shown.flatMap((offer) => [...offer.accounts])),
  });
  const rests = new Map(rows.map((row) => [row.credentialId, row.resetsAt]));
  return {
    connections: shown.flatMap((offer) => {
      // On unless the person turned it off: every connection offered is in it.
      const inPool = !off.has(offer.provider);
      return offer.offered.map((credentialId) => {
        const resetsAt = rests.get(credentialId);
        return {
          credentialId,
          pooled: inPool,
          ...(inPool && resetsAt && resetsAt.getTime() > now
            ? { opensAt: resetsAt.toISOString() }
            : {}),
        };
      });
    }),
  } satisfies DozoModelPool;
}

/** The person's pool as settings show it. */
export async function readDozoModelPool(
  deps: PoolDeps,
  userId: string,
  now = Date.now(),
): Promise<DozoModelPool> {
  return readPool(deps, userId, await poolOffers(deps, userId), now);
}

/**
 * Pools every connection offered beside `credentialId`, or takes its provider's connections out.
 * A connection that is not the person's, or offers no pool, is refused.
 */
export async function setDozoModelPool(
  deps: PoolDeps,
  userId: string,
  input: { credentialId: string; pooled: boolean },
  now = Date.now(),
): Promise<{ pool: DozoModelPool; provider: string }> {
  const offers = await poolOffers(deps, userId);
  const offer = offers.find((entry) => entry.offered.includes(input.credentialId));
  if (!offer || offer.offered.length < 2) {
    const known = offers.some((entry) =>
      [...entry.offered, ...entry.others].includes(input.credentialId),
    );
    throw known
      ? new ClientError("BAD_REQUEST", "This connection can't hand over to another.")
      : new ClientError("NOT_FOUND", "Connection not found.");
  }
  await deps.prisma.$transaction(async (tx) => {
    // compat-shim(after v0.16.0): the previous release reads who is pooled from these rows.
    for (const credentialId of offer.offered)
      await setModelPoolMember(tx, { userId, credentialId }, input.pooled);
    for (const credentialId of offer.others)
      await setModelPoolMember(tx, { userId, credentialId }, false);
    await setModelPoolTurnedOff(tx, { userId, provider: offer.provider }, !input.pooled);
  });
  return { pool: await readPool(deps, userId, offers, now), provider: offer.provider };
}

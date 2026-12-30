import type { BillingKind } from "@rakazo/contracts";
import { ClientError, MODEL_CREDITS_EXHAUSTED_ERROR } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { currentDbContext, runAsSystem, runAsSystemInTransaction } from "../database/row-security.js";
import { GUEST_ROLE, ownedOrganizationId } from "./billing.js";
import { mediaAllowancePlan, sandboxAllowancePlan, speechAllowancePlan } from "./dozo-allowance.js";

type Tx = Prisma.TransactionClient;
type Scope = { userId: string; spaceId: string };
type Service = Extract<BillingKind, "computer" | "speech" | "image" | "video">;

export function isPlanService(kind: string): kind is Service {
  return kind === "computer" || kind === "speech" || kind === "image" || kind === "video";
}

/** Re-read the membership on reservation. A guest's media never spends the host's allowance. */
export async function mediaPayer(db: Tx, scope: Scope) {
  const context = currentDbContext();
  if (context?.kind === "tenant" &&
    (context.spaceId !== scope.spaceId || context.userId !== scope.userId)) return null;
  const membership = await db.spaceMember.findUnique({
    where: { spaceId_userId: { spaceId: scope.spaceId, userId: scope.userId } },
    select: { member: { select: { organizationId: true, role: true } } },
  });
  if (!membership) return null;
  return membership.member.role === GUEST_ROLE
    ? ownedOrganizationId(db, scope.userId)
    : membership.member.organizationId;
}

/** Before the ledger, media and speech were recorded separately. Never count a migrated job twice. */
async function legacySpend(tx: Tx, organizationId: string, since: Date, kind: Service) {
  if (kind === "computer") return 0n; // The independent running-time check covers earlier runs.
  const [row] = kind === "speech"
    ? await tx.$queryRaw<{ spent: bigint }[]>`
        SELECT COALESCE(SUM(s."accountedMicros"), 0)::bigint AS spent FROM speech_costs s
        WHERE s."organizationId" = ${organizationId} AND s."createdAt" >= ${since}
          AND NOT EXISTS (SELECT 1 FROM model_credit_entries e
            WHERE e."organizationId" = s."organizationId" AND e."callId" = 'speech:' || s.id)`
    : await tx.$queryRaw<{ spent: bigint }[]>`
        SELECT COALESCE(SUM(m."amountMicros"), 0)::bigint AS spent FROM media_charges m
        WHERE m."organizationId" = ${organizationId} AND m."createdAt" >= ${since}
          AND NOT EXISTS (SELECT 1 FROM model_credit_entries e
            WHERE e."organizationId" = m."organizationId" AND e."callId" = m.source)`;
  return row!.spent;
}

async function balance(tx: Tx, kind: Service, organizationId: string, now: Date) {
  const plan = kind === "computer"
    ? await sandboxAllowancePlan(tx, organizationId, now)
    : kind === "speech"
      ? await speechAllowancePlan(tx, organizationId, now)
      : await mediaAllowancePlan(tx, organizationId, now);
  if (!plan) return null;
  const limitMicros = "limitCents" in plan
    ? BigInt(plan.limitCents) * 10_000n
    : BigInt(plan.limitMicros);
  const trial = "trial" in plan && plan.trial;
  if (!limitMicros) return { limitMicros, leftMicros: 0n, trial };
  const kinds = kind === "image" || kind === "video" ? ["image", "video"] : [kind];
  const [ledger, legacy] = await Promise.all([
    tx.billingEntry.aggregate({
      where: {
        organizationId,
        kind: { in: kinds },
        ...(kind === "computer" && { fundedMicros: 0n }),
        callId: { not: null },
        createdAt: { gte: plan.since },
      },
      _sum: { amountMicros: true },
    }),
    legacySpend(tx, organizationId, plan.since, kind),
  ]);
  // The negative side includes pending reservations. The plan's matching offset has no call id.
  const left = limitMicros + (ledger._sum.amountMicros ?? 0n) - legacy;
  return { limitMicros, leftMicros: left > 0n ? left : 0n, trial };
}

/** Advisory only. The wallet lock serializes the authoritative check with other reservations. */
export function serviceAllowance(tx: Tx, kind: Service, organizationId: string, now = new Date()) {
  return runAsSystem("read the paying organization's service allowance across Spaces", () =>
    balance(tx, kind, organizationId, now),
  );
}

const offsetSource = (callId: string) => `dozo-allowance:${callId}`;

/**
 * The normal call entry counts toward member and operator budgets. An equal offset without a
 * call id covers it from its own pool. Neither entry ever adds a lot or touches the AI balance.
 */
export async function reservePlanService(
  tx: Tx,
  kind: Service,
  organizationId: string,
  attribution: { spaceId?: string | undefined; userId?: string | undefined } | undefined,
  callId: string,
  amountMicros: bigint,
  now: Date,
) {
  const spaceId = attribution?.spaceId;
  const userId = attribution?.userId;
  if (!spaceId || !userId) throw new ClientError("FORBIDDEN", "Missing service owner");
  const payer = kind === "image" || kind === "video"
    ? await mediaPayer(tx, { spaceId, userId })
    : (await tx.space.findUnique({ where: { id: spaceId }, select: { organizationId: true } }))
        ?.organizationId;
  if (payer !== organizationId) throw new ClientError("FORBIDDEN", "The paying account changed");
  const room = await runAsSystemInTransaction(tx, "count the payer's service holds across Spaces", () =>
    balance(tx, kind, organizationId, now),
  );
  if (!room || amountMicros > room.leftMicros) throw new Error(MODEL_CREDITS_EXHAUSTED_ERROR);
  await tx.billingEntry.create({
    data: { organizationId, source: offsetSource(callId), amountMicros, kind, createdAt: now },
  });
}

/** Settle both sides inside the existing transaction, including retries, corrections and releases. */
export async function settlePlanService(
  tx: Tx,
  entry: { id: string; organizationId: string; kind: string; fundedMicros: bigint | null },
  amountMicros: bigint,
) {
  if (entry.fundedMicros !== 0n || !isPlanService(entry.kind)) return false;
  const offset = await tx.billingEntry.updateMany({
    where: {
      source: offsetSource(entry.id),
      organizationId: entry.organizationId,
      kind: entry.kind,
      callId: null,
    },
    data: { amountMicros: -amountMicros },
  });
  if (!offset.count) return false;
  await tx.billingEntry.update({
    where: { id: entry.id },
    data: { pending: false, amountMicros },
  });
  return true;
}

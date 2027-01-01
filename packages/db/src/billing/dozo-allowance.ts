import {
  BYOK_TIERS,
  CREDITS_SANDBOX_ALLOWANCE_PERCENT,
  DEV_SANDBOX_SIZE_HOURLY_COST_MICROS,
  DevSandboxSizeSchema,
  MEDIA_ALLOWANCE_CENTS,
  SANDBOX_HOURLY_COST_MICROS,
  SPEECH_ALLOWANCE_PERCENT,
  TRIAL_SANDBOX_ALLOWANCE_CENTS,
} from "@rakazo/contracts";
import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";
import {
  DOZO_PLAN_GRANT_SELECT,
  grantedAllowanceCents,
  grantInForce,
  paidTierOf,
} from "../dozo-plan-grant.js";
import type { PlanLimitsByTier } from "../dozo-plan-quotas.js";
import { readPlanLimits } from "../dozo-plan-quotas.js";
import { activeFreeByokTier, FREE_BYOK_ACCOUNT_SELECT, hasBillingAccess } from "./billing.js";
import { billingConfiguration } from "./billing-configuration.js";
import { memberBudgetRoomMicros } from "./member-budget.js";
import { modelCreditCapRoomMicros } from "./model-credit-cap.js";
import { unifiedPlanAllowanceWindow } from "./plan-allowance.js";

type PlanDb = Pick<PrismaClient, "deploymentSettings" | "organization">;
type GrantDb = Pick<PrismaClient, "accessGrant">;
type AllowanceDb = PlanDb & GrantDb & Pick<PrismaClient, "billingAuditEvent" | "dozoPlanQuota">;

/** One normal legacy computer recheck, shared with the metered run scheduler. */
export const LEGACY_RECHECK_MS = 15 * 60_000;

/** The computer allowance and Usage share one UTC window, including yearly anniversaries. */
export function monthlyBillingPeriod(
  billing:
    | {
        status: string | null;
        currentPeriodStartsAt: Date | null;
        currentPeriodEndsAt?: Date | null;
        byokInterval: string | null;
      }
    | null
    | undefined,
  now: Date,
) {
  const live = hasBillingAccess(billing?.status ?? null);
  const start = live && billing?.currentPeriodStartsAt;
  const end = billing?.currentPeriodEndsAt;
  const month = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  if (!start || start > now) return { since: new Date(month), reset: next };
  if (billing?.byokInterval !== "year") return { since: start, reset: end ?? null };
  const horizon = end ?? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 1));
  const window = unifiedPlanAllowanceWindow(start, horizon, "year", now);
  return { since: window?.start ?? new Date(month), reset: window?.end ?? null };
}

async function allowanceInputs(db: PlanDb, organizationId: string, now: Date) {
  const settings = await db.deploymentSettings.findUnique({
    where: { id: "default" },
    select: { modelCreditsEnabled: true },
  });
  if (!settings?.modelCreditsEnabled) return null;
  const organization = await db.organization.findUnique({
    where: { id: organizationId },
    select: {
      modelCredits: { select: FREE_BYOK_ACCOUNT_SELECT },
      dozoPlanGrant: { select: DOZO_PLAN_GRANT_SELECT },
      billing: {
        select: {
          creditAmountCents: true,
          status: true,
          subscriptionId: true,
          endedAt: true,
          trialEndsAt: true,
          cancelAtPeriodEnd: true,
          currentPeriodStartsAt: true,
          currentPeriodEndsAt: true,
          byokInterval: true,
          byokTier: true,
          byokPriceCents: true,
        },
      },
    },
  });
  const billing = organization?.billing;
  const account = organization?.modelCredits;
  const free = activeFreeByokTier(account, billing?.status ?? null, now);
  const live =
    hasBillingAccess(billing?.status ?? null) &&
    !billing?.endedAt &&
    (billing?.status !== "trialing" || !billing.trialEndsAt || billing.trialEndsAt > now) &&
    (!billing?.currentPeriodEndsAt || billing.currentPeriodEndsAt > now);
  const paid =
    live && (billing?.byokPriceCents || account?.mode === "byok") ? paidTierOf(billing) : null;
  return {
    ...monthlyBillingPeriod(billing, now),
    billing,
    mode: account?.mode,
    grant: grantInForce(organization?.dozoPlanGrant, now),
    free,
    tier: free?.tier ?? paid,
    live,
  };
}

/** Only grants for this service contribute to its pool or start its usage window. */
async function creditPool(db: GrantDb, organizationId: string, kind: "computer" | "speech") {
  const granted = await db.accessGrant.aggregate({
    where: {
      organizationId,
      appliedAt: { not: null },
      creditCents: { gt: 0 },
      OR: [{ allowedKinds: { isEmpty: true } }, { allowedKinds: { has: kind } }],
    },
    _sum: { creditCents: true },
    _min: { appliedAt: true },
  });
  return granted._sum.creditCents && granted._min.appliedAt
    ? { cents: granted._sum.creditCents, since: granted._min.appliedAt }
    : null;
}

/** Old extra-hour grants survive in the immutable journal after upstream drops their table. */
async function extraAllowance(
  db: AllowanceDb,
  organizationId: string,
  since: Date,
  until: { lte: Date } | { lt: Date },
) {
  const events = await runAsSystem("the organization's recorded extra computer hours", () =>
    db.billingAuditEvent.findMany({
      where: {
        organizationId,
        kind: "computer_allowance_granted",
        source: { startsWith: "computer-allowance:" },
        createdAt: { gte: since, ...until },
      },
      select: { details: true },
    }),
  );
  let cents = 0;
  for (const { details } of events) {
    if (!details || typeof details !== "object" || Array.isArray(details)) continue;
    const value = details.amountCents;
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 1_000_000)
      cents += value;
  }
  return cents;
}

/** Starts, wakeups and running machines all draw on the same organization's hosted time. */
export async function sandboxAllowancePlan(
  db: AllowanceDb,
  organizationId: string,
  now = new Date(),
  quotas?: PlanLimitsByTier,
) {
  const plan = await allowanceInputs(db, organizationId, now);
  if (!plan) return null;
  const { billing, grant, free } = plan;
  const start = billing?.currentPeriodStartsAt;
  const end = billing?.currentPeriodEndsAt;
  // Web and store renewals may arrive after the boundary. Freeze the confirmed allowance
  // for one recheck and keep counting every run through now, including those starting late.
  const expiredEnd = end && end <= now ? end : null;
  const paidTier = expiredEnd && (billing?.byokPriceCents ?? 0) > 0 ? paidTierOf(billing) : null;
  const renewing =
    billing?.status === "active" &&
    billing.subscriptionId &&
    !billing.endedAt &&
    billing.cancelAtPeriodEnd === false &&
    // Paid store SKUs can also be "standard". They carry no base hours, only explicit extras.
    (paidTier || (billing.creditAmountCents ?? 0) > 0) &&
    expiredEnd &&
    start &&
    start < expiredEnd &&
    (!billing.trialEndsAt || billing.trialEndsAt <= start) &&
    now.getTime() - expiredEnd.getTime() < LEGACY_RECHECK_MS
      ? expiredEnd
      : null;
  const live = plan.live || renewing !== null;
  const tier = renewing ? paidTier : plan.tier;
  const period = renewing ? monthlyBillingPeriod(billing, new Date(renewing.getTime() - 1)) : plan;
  const reset = renewing ? null : period.reset;
  const trial = billing?.status === "trialing";
  const [limits, pool] = await Promise.all([
    quotas ?? readPlanLimits(db),
    !trial && !tier && plan.mode !== "byok" && !billing?.creditAmountCents
      ? creditPool(db, organizationId, "computer")
      : null,
  ]);
  const share = (cents: number) => Math.floor((cents * CREDITS_SANDBOX_ALLOWANCE_PERCENT) / 100);
  const base = pool
    ? share(pool.cents)
    : trial
      ? live && !billing.cancelAtPeriodEnd
        ? TRIAL_SANDBOX_ALLOWANCE_CENTS
        : 0
      : tier
        ? limits[tier].computerAllowanceCents
        : share(live ? (billing?.creditAmountCents ?? 0) : 0);
  const plans = billingConfiguration().plans;
  const cap = trial ? plans.trial.limits.computer : tier && plans[tier].limits.computer;
  const included = Math.min(base, cap ?? base);
  const granted = grantedAllowanceCents(grant, now, limits);
  const gift = Math.min(granted, (grant && plans[grant.tier].limits.computer) ?? granted);
  const allowance = Math.max(billing?.status === "past_due" ? 0 : included, gift);
  const since = pool?.since ?? period.since;
  const lastDay = end && end < now ? end : now;
  // A one-time pool may predate the last subscription. Its old monthly extras must not reopen.
  const lastPeriod =
    pool && start && billing?.byokInterval === "year"
      ? unifiedPlanAllowanceWindow(start, new Date(lastDay.getTime() + 1), "year", lastDay)?.start
      : start;
  const extraBoundary = pool ? lastPeriod : renewing ? null : expiredEnd;
  const extraSince = extraBoundary && extraBoundary > since ? extraBoundary : since;
  // A grant stamped at the boundary belongs to the next period. Wait for confirmation
  // even after the recheck expires, so a delayed renewal cannot reopen the computer.
  const extraCents =
    expiredEnd && billing?.status === "active" && !renewing
      ? 0
      : await extraAllowance(
          db,
          organizationId,
          extraSince,
          renewing ? { lt: renewing } : { lte: now },
        );
  const resetsAt =
    allowance > 0 &&
    !pool &&
    !trial &&
    reset &&
    reset > now &&
    !(live && billing?.cancelAtPeriodEnd) &&
    !(free && free.expiresAt <= reset)
      ? reset
      : null;
  const expiry = [
    grant?.endsAt,
    free?.expiresAt,
    live && end,
    reset,
    trial && billing.trialEndsAt,
    renewing && new Date(renewing.getTime() + LEGACY_RECHECK_MS),
  ]
    .filter((at): at is Date => Boolean(at && at > now))
    .sort((a, b) => a.getTime() - b.getTime())[0];
  return { limitCents: allowance + extraCents, extraCents, since, resetsAt, expiry, limits };
}

export async function speechAllowancePlan(
  db: PlanDb & GrantDb,
  organizationId: string,
  now = new Date(),
) {
  const plan = await allowanceInputs(db, organizationId, now);
  if (!plan) return null;
  const { billing, free, grant, live, tier, since } = plan;
  const trial = billing?.status === "trialing";
  const price = (id: keyof typeof BYOK_TIERS) => BYOK_TIERS[id].monthlyPriceCents ?? 0;
  const paid = free
    ? price(free.tier)
    : !live || trial
      ? 0
      : tier && billing?.byokPriceCents
        ? price(tier)
        : (billing?.creditAmountCents ?? 0);
  const cents = Math.max(paid, grant ? price(grant.tier) : 0);
  const pool = !cents && !trial ? await creditPool(db, organizationId, "speech") : null;
  return {
    limitMicros: BigInt(pool?.cents ?? cents) * BigInt(SPEECH_ALLOWANCE_PERCENT) * 100n,
    since: pool?.since ?? since,
  };
}

export async function mediaAllowancePlan(db: PlanDb, organizationId: string, now = new Date()) {
  const plan = await allowanceInputs(db, organizationId, now);
  if (!plan) return null;
  const { billing, grant, free, live, since } = plan;
  const trial = billing?.status === "trialing" && !grant;
  const paid = live && Boolean(billing?.byokPriceCents || billing?.creditAmountCents);
  return {
    limitMicros: !trial && (paid || free || grant) ? MEDIA_ALLOWANCE_CENTS * 10_000 : 0,
    since,
    trial,
  };
}

type SandboxRunHours = {
  computerId: string;
  kind: string;
  size: string | null;
  ownConnection: boolean;
  hours: number;
  running: number;
};

/** Include open stretches and only the part of a stretch inside this organization's window. */
export function sandboxRunHours(
  db: Pick<PrismaClient, "$queryRaw">,
  organizationId: string,
  since: Date,
  now: Date,
) {
  return runAsSystem("computer allowance across an organization's Spaces", () =>
    db.$queryRaw<SandboxRunHours[]>(Prisma.sql`
      SELECT r."computerId", r.kind, r.size, r."ownConnection",
        COUNT(*) FILTER (WHERE r."endedAt" IS NULL)::int AS running,
        SUM(GREATEST(0, EXTRACT(EPOCH FROM (
          LEAST(COALESCE(r."endedAt", ${now}::timestamp(3)), ${now}::timestamp(3),
            -- A paid stretch from the previous release must not spend the plan a second time.
            -- Sponsored holds have fundedMicros = 0 and still count as plan time.
            CASE WHEN r."billedFrom" IS NOT NULL AND EXISTS (
              SELECT 1 FROM model_credit_entries e
              WHERE e."organizationId" = s."organizationId" AND e.kind = 'computer'
                AND e."fundedMicros" > 0
                AND e."callId" = 'computer:' || r."computerId" || ':' ||
                  (EXTRACT(EPOCH FROM r."startedAt") * 1000)::bigint ||
                  CASE WHEN r."startedAt" = r."billedFrom" THEN ''
                       ELSE ':' || (EXTRACT(EPOCH FROM r."billedFrom") * 1000)::bigint END
            ) THEN r."billedFrom" END)
          - GREATEST(r."startedAt", ${since}::timestamp(3))
        ))))::float8 / 3600 AS hours
      FROM "computer_runs" r
      JOIN "spaces" s ON s.id = r."spaceId"
      WHERE s."organizationId" = ${organizationId}
        AND r."startedAt" <= ${now}::timestamp(3)
        AND (r."endedAt" IS NULL OR r."endedAt" > ${since}::timestamp(3))
      GROUP BY r."computerId", r.kind, r.size, r."ownConnection"`),
  );
}

export function planHourMicros(size: string | null | undefined) {
  const parsed = DevSandboxSizeSchema.safeParse(size).data;
  return parsed ? DEV_SANDBOX_SIZE_HOURLY_COST_MICROS[parsed] : SANDBOX_HOURLY_COST_MICROS;
}

/** One clock for running, scheduled and metered computers. Ordinary credit purchases buy no hours. */
export async function legacyComputerAllowanceLeft(
  db: AllowanceDb & Pick<PrismaClient, "$queryRaw">,
  organizationId: string,
  now = new Date(),
  quotas?: PlanLimitsByTier,
) {
  const plan = await sandboxAllowancePlan(db, organizationId, now, quotas);
  if (!plan) return null;
  const costs = new Map<string, number>();
  let usedMicros = 0;
  let runningRate = 0;
  for (const run of await sandboxRunHours(db, organizationId, plan.since, now)) {
    if (run.ownConnection || run.kind === "desktop") continue;
    const hourly = planHourMicros(run.size);
    const cost = hourly * run.hours;
    if (cost > 0) costs.set(run.computerId, (costs.get(run.computerId) ?? 0) + cost);
    usedMicros += cost;
    runningRate += hourly * run.running;
  }
  const limitMicros = plan.limitCents * 10_000;
  usedMicros = Math.round(usedMicros);
  return {
    costs,
    limits: plan.limits,
    usedMicros,
    limitMicros,
    remainingMicros: BigInt(Math.max(0, limitMicros - usedMicros)),
    runningRate,
    resetsAt: plan.resetsAt,
    expiry: plan.expiry,
  };
}

/** Member and operator budgets can restrict a plan. They cannot enlarge it with wallet funds. */
export function fundableComputerAllowance(
  db: PrismaClient,
  organizationId: string,
  userId: string,
  now = new Date(),
) {
  return runAsSystem(
    "check one member's hosted time within the organization's allowance",
    async () => {
      const [plan, member, cap] = await Promise.all([
        legacyComputerAllowanceLeft(db, organizationId, now),
        memberBudgetRoomMicros(db, organizationId, userId, now),
        modelCreditCapRoomMicros(db, userId),
      ]);
      if (!plan) return null;
      let fundsMicros = plan.remainingMicros;
      for (const room of [member, cap]) {
        if (room !== null && room < fundsMicros) fundsMicros = room > 0n ? room : 0n;
      }
      return {
        fundsMicros,
        resetsAt: plan.resetsAt,
        expiry: plan.expiry,
        limits: plan.limits,
        capped: member !== null || cap !== null,
      };
    },
  );
}

import {
  BYOK_TIERS,
  CREDITS_SANDBOX_ALLOWANCE_PERCENT,
  MEDIA_ALLOWANCE_CENTS,
  SPEECH_ALLOWANCE_PERCENT,
  storeStandardPlan,
  TRIAL_SANDBOX_ALLOWANCE_CENTS,
} from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import {
  mediaAllowancePlan,
  monthlyBillingPeriod,
  sandboxAllowancePlan,
  speechAllowancePlan,
} from "./dozo-allowance.js";

const now = new Date("2028-03-10T14:00:00Z");
const monthStart = new Date("2028-03-01T00:00:00Z");
const nextMonth = new Date("2028-04-01T00:00:00Z");
const yearly = {
  status: "active",
  byokInterval: "year",
  currentPeriodStartsAt: new Date("2028-01-31T15:00:00Z"),
  currentPeriodEndsAt: new Date("2029-01-31T15:00:00Z"),
};
const anniversary = new Date("2028-02-29T15:00:00Z");
const next = new Date("2028-03-31T15:00:00Z");
const paid = { ...yearly, byokTier: "pro", byokPriceCents: 4900 };
const speech = (cents: number) => BigInt(cents * SPEECH_ALLOWANCE_PERCENT) * 100n;

function fixture({
  billing = null,
  mode = "byok",
  enabled = true,
  pool = 0,
  grant = null,
  named = null,
  events = [],
}: {
  billing?: object | null;
  mode?: string;
  enabled?: boolean;
  pool?: number;
  grant?: { tier: string; endsAt: Date } | null;
  named?: { tier: string; expiresAt: Date } | null;
  events?: unknown[];
} = {}) {
  const audit: unknown[] = [];
  const prisma = {
    deploymentSettings: { findUnique: async () => ({ modelCreditsEnabled: enabled }) },
    organization: {
      findUnique: async () => ({
        billing,
        dozoPlanGrant: grant,
        modelCredits: { mode, freeByokTiers: named ? [named] : [] },
      }),
    },
    dozoPlanQuota: { findMany: async () => [] },
    billingAuditEvent: {
      findMany: async ({ where }: { where: unknown }) => {
        audit.push(where);
        return events.map((details) => ({ details }));
      },
    },
    accessGrant: {
      aggregate: async () => ({
        _sum: { creditCents: pool },
        _min: { appliedAt: pool && yearly.currentPeriodStartsAt },
      }),
    },
  } as unknown as PrismaClient;
  return {
    audit,
    computer: (at = now) => sandboxAllowancePlan(prisma, "payer", at),
    media: () => mediaAllowancePlan(prisma, "payer", now),
    speech: () => speechAllowancePlan(prisma, "payer", now),
  };
}

describe("the monthly service window", () => {
  it("clips a yearly anniversary to leap day without shifting the next anniversary", () => {
    expect(monthlyBillingPeriod(yearly, now)).toEqual({ since: anniversary, reset: next });
    expect(monthlyBillingPeriod(yearly, next).since).toEqual(next);
    expect(monthlyBillingPeriod({ ...yearly, currentPeriodEndsAt: null }, next).reset).toEqual(
      new Date("2028-04-30T15:00:00Z"),
    );
    expect(monthlyBillingPeriod({ ...yearly, byokInterval: "month" }, now)).toEqual({
      since: yearly.currentPeriodStartsAt,
      reset: yearly.currentPeriodEndsAt,
    });
    expect(monthlyBillingPeriod({ ...yearly, currentPeriodStartsAt: next }, now)).toEqual({
      since: monthStart,
      reset: nextMonth,
    });
    expect(monthlyBillingPeriod({ ...yearly, currentPeriodEndsAt: now }, now)).toEqual({
      since: monthStart,
      reset: null,
    });
    expect(monthlyBillingPeriod(null, now)).toEqual({ since: monthStart, reset: nextMonth });
  });

  it("counts only valid journal grants for this organization and its actual period", async () => {
    const plan = fixture({
      billing: paid,
      events: [null, "bad", [], {}, { amountCents: -3 }, { amountCents: 0.5 },
        { amountCents: 1_000_001 }, { amountCents: 5 }, { amountCents: 7 }],
    });
    expect(await plan.computer()).toMatchObject({
      since: anniversary,
      limitCents: BYOK_TIERS.pro.computerAllowanceCents + 12,
      extraCents: 12,
      expiry: next,
      resetsAt: next,
    });
    expect(plan.audit).toEqual([{
      organizationId: "payer",
      kind: "computer_allowance_granted",
      source: { startsWith: "computer-allowance:" },
      createdAt: { gte: anniversary, lte: now },
    }]);
  });

  it("keeps a one-time credit pool separate from monthly renewals", async () => {
    const pool = fixture({ mode: "credits", pool: 501, billing: { ...paid, status: "canceled" } });
    expect(await pool.computer()).toMatchObject({
      since: yearly.currentPeriodStartsAt,
      limitCents: Math.floor((501 * CREDITS_SANDBOX_ALLOWANCE_PERCENT) / 100),
      resetsAt: null,
    });
    expect(pool.audit).toMatchObject([{ createdAt: { gte: anniversary } }]);
    expect(await pool.speech()).toEqual({
      since: yearly.currentPeriodStartsAt,
      limitMicros: speech(501),
    });
    expect((await pool.media())?.limitMicros).toBe(0);
  });

  it("does not require a wallet on an unbilled server or grant hours to a lapsed plan", async () => {
    const off = fixture({ enabled: false });
    expect(await Promise.all([off.computer(), off.media(), off.speech()])).toEqual([null, null, null]);
    expect(off.audit).toEqual([]);
    for (const billing of [null, { ...paid, currentPeriodEndsAt: now }, { ...paid, status: "canceled" }]) {
      const plan = fixture({ billing });
      expect((await plan.computer())?.limitCents).toBe(0);
      expect((await plan.media())?.limitMicros).toBe(0);
      expect((await plan.speech())?.limitMicros).toBe(0n);
    }
  });

  it("keeps only the confirmed month's extra hours while a yearly renewal is pending", async () => {
    const end = new Date(now.getTime() - 2 * 60_000);
    const billing = {
      ...paid, subscriptionId: "sub_existing", cancelAtPeriodEnd: false, currentPeriodEndsAt: end,
    };
    const plan = fixture({ billing, events: [{ amountCents: 20 }] });
    expect(await plan.computer()).toMatchObject({
      since: anniversary, resetsAt: null, limitCents: 2020, extraCents: 20,
      expiry: new Date(end.getTime() + 15 * 60_000),
    });
    expect(plan.audit).toMatchObject([{ createdAt: { gte: anniversary, lt: end } }]);
    expect((await plan.media())?.limitMicros).toBe(0);
    expect((await plan.speech())?.limitMicros).toBe(0n);
  });

  it.each(["sub", "apple", "play"])("ends the %s renewal window exactly 15 minutes after the paid period", async (provider) => {
    const start = new Date("2028-02-10T14:00:00Z");
    const end = now;
    const expiry = new Date(end.getTime() + 15 * 60_000);
    const plan = fixture({ billing: {
      ...paid, byokInterval: "month", subscriptionId: provider + "_existing",
      storePurchaseToken: provider === "sub" ? null : "store",
      trialEndsAt: start, cancelAtPeriodEnd: false,
      currentPeriodStartsAt: start, currentPeriodEndsAt: end,
    } });
    for (const at of [end, new Date(expiry.getTime() - 1)]) {
      expect(await plan.computer(at)).toMatchObject({
        since: start, limitCents: 2000, resetsAt: null, expiry,
      });
    }
    expect((await plan.computer(expiry))?.limitCents).toBe(0);
    expect(plan.audit).toMatchObject([
      { createdAt: { gte: start, lt: end } },
      { createdAt: { gte: start, lt: end } },
    ]);
  });

  it.each(["legacy", "unified"] as const)("carries only explicit extras for a paid %s store SKU", async (generation) => {
    const sku = storeStandardPlan(generation, "month");
    const billing = {
      status: "active", subscriptionId: "play_existing", storePurchaseToken: "store",
      byokTier: sku.tier, byokPriceCents: sku.priceCents, byokInterval: sku.interval,
      cancelAtPeriodEnd: false, currentPeriodStartsAt: monthStart, currentPeriodEndsAt: now,
    };
    expect((await fixture({ billing }).computer())?.limitCents).toBe(0);
    const events = [{ amountCents: 20 }];
    const plan = fixture({ billing, events });
    expect(await plan.computer()).toMatchObject({
      since: monthStart, limitCents: 20, extraCents: 20, resetsAt: null,
    });
    expect(plan.audit).toMatchObject([{ createdAt: { gte: monthStart, lt: now } }]);
    expect((await plan.computer(new Date(now.getTime() + 15 * 60_000)))?.limitCents).toBe(0);
    for (const change of [{ byokPriceCents: null }, { byokPriceCents: 0 }, { cancelAtPeriodEnd: true }]) {
      const ineligible = fixture({ billing: { ...billing, ...change }, events });
      expect((await ineligible.computer())?.limitCents).toBe(0);
    }
  });

  it("keeps the previous credit subscription's allowance separate from wallet purchases", async () => {
    const plan = fixture({
      mode: "credits", pool: 50_000,
      billing: {
        ...yearly, byokInterval: null, subscriptionId: "sub_credits", creditAmountCents: 5000,
        currentPeriodStartsAt: monthStart, currentPeriodEndsAt: now, cancelAtPeriodEnd: false,
      },
    });
    expect(await plan.computer()).toMatchObject({
      since: monthStart, limitCents: 1000, resetsAt: null,
    });
    expect((await plan.computer(new Date(now.getTime() + 15 * 60_000)))?.limitCents).toBe(0);
  });

  it("never extends a canceled, delinquent, free, trial or gifted period", async () => {
    const end = now;
    const billing = {
      ...paid, subscriptionId: "sub_existing", cancelAtPeriodEnd: false, currentPeriodEndsAt: end,
    };
    for (const change of [
      { status: "canceled" }, { status: "past_due" }, { status: "trialing" },
      { cancelAtPeriodEnd: true }, { subscriptionId: null }, { trialEndsAt: end },
      { byokTier: "standard", byokPriceCents: null }, { byokPriceCents: 0 },
      { byokTier: null }, { currentPeriodStartsAt: end },
      { endedAt: end }, { byokPriceCents: null }, { currentPeriodStartsAt: null },
    ]) {
      const expired = fixture({ billing: { ...billing, storePurchaseToken: "store", ...change } });
      expect((await expired.computer())?.limitCents).toBe(0);
    }
    const expiredGift = fixture({ grant: { tier: "pro", endsAt: end } });
    expect((await expiredGift.computer())?.limitCents).toBe(0);
    const expiredNamed = fixture({ named: { tier: "max", expiresAt: end } });
    expect((await expiredNamed.computer())?.limitCents).toBe(0);
    const trial = { ...paid, status: "trialing", trialEndsAt: now };
    expect((await fixture({ billing: trial }).computer())?.limitCents).toBe(0);
    const gift = fixture({ billing: trial, grant: { tier: "pro", endsAt: next } });
    expect((await gift.computer())?.limitCents).toBe(2000);
  });

  it("continues a live subscription to its end, without promising a renewal", async () => {
    const plan = fixture({ billing: { ...paid, cancelAtPeriodEnd: true }, mode: "credits" });
    expect(await plan.computer()).toMatchObject({ limitCents: 2000, resetsAt: null });
    expect(await plan.speech()).toMatchObject({ limitMicros: speech(4900) });
    expect(await plan.media()).toMatchObject({ limitMicros: MEDIA_ALLOWANCE_CENTS * 10_000 });
    const credits = fixture({ billing: { ...yearly, creditAmountCents: 5000 }, mode: "credits" });
    expect((await credits.computer())?.limitCents).toBe(1000);
    expect((await credits.speech())?.limitMicros).toBe(speech(5000));
    expect((await credits.media())?.limitMicros).toBe(1_000_000);
  });

  it("does not fund speech or media from an own-key tier without a paid price", async () => {
    const plan = fixture({ billing: { ...paid, byokPriceCents: null } });
    expect((await plan.speech())?.limitMicros).toBe(0n);
    expect((await plan.media())?.limitMicros).toBe(0);
  });

  it("keeps a trial limited and a named paid grant distinct from Free", async () => {
    const billing = { ...paid, status: "trialing" };
    const trial = fixture({ billing });
    expect(await trial.computer()).toMatchObject({ limitCents: TRIAL_SANDBOX_ALLOWANCE_CENTS });
    expect(await trial.media()).toMatchObject({ trial: true, limitMicros: 0 });
    expect((await trial.speech())?.limitMicros).toBe(0n);
    const cancelled = fixture({ billing: { ...billing, cancelAtPeriodEnd: true } });
    expect((await cancelled.computer())?.limitCents).toBe(0);
    const named = fixture({ named: { tier: "max", expiresAt: next } });
    expect(await named.computer()).toMatchObject({ limitCents: 4000, resetsAt: null, expiry: next });
    expect((await named.speech())?.limitMicros).toBe(speech(9900));
    expect((await named.media())?.limitMicros).toBe(1_000_000);
    const gift = fixture({ billing, grant: { tier: "pro", endsAt: next } });
    expect((await gift.computer())?.limitCents).toBe(2000);
    expect((await gift.speech())?.limitMicros).toBe(speech(4900));
    expect(await gift.media()).toMatchObject({ limitMicros: 1_000_000, trial: false });
  });
});

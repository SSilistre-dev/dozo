import {
  BYOK_TIERS,
  ByokTierSchema,
  byokTierPriceCents,
  planOffered,
  planOnSale,
  sandboxAllowanceHours,
} from "@rakazo/contracts";
import { MODEL_UNPRICED_FOR_CREDITS_ERROR } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import {
  billingConfiguration,
  byokPlanFree,
  byokTierTerms,
  customerPriceUsd,
  isUnifiedPlanPrice,
  minuteKindHourMicros,
  requireBillingConfiguration,
} from "./billing-configuration.js";
import { dozoBillingConfiguration } from "./dozo-billing-configuration.js";
import { fundableCreditMicros, reserveCredits } from "./model-credits.js";
import {
  holdSession,
  sessionFundedSeconds,
  sessionStartFunded,
  sessionTimeLeft,
} from "./session-holds.js";
import { reserveWebSearch } from "./web-search-holds.js";

describe("the deployment's plan catalog", () => {
  it("starts with validated defaults and no fourth tier, no AI credit and no extra configuration", () => {
    requireBillingConfiguration(true);
    requireBillingConfiguration(false);
    const config = billingConfiguration({});
    expect(config.plans.ultra).toBeUndefined();
    expect(config.plans.standard.monthlyPriceCents).toBeNull();
    expect(config.plans.trial.includedCreditCents).toBe(0);
    expect(config.kinds.paid_service).toEqual({ multiple: 1.2 });
    expect(config.kinds.computer).toEqual({
      unitPricesUsd: { "standard-hour": 0.05, "large-hour": 0.1, "xlarge-hour": 0.2 },
    });
    expect(byokPlanFree()).toBe(true);
    expect(ByokTierSchema.options).toEqual(["standard", "pro", "max"]);
    for (const tier of ByokTierSchema.options) {
      const terms = byokTierTerms(tier);
      expect(terms?.includedCreditCents).toBe(0);
      expect(terms?.aiUsageMultiple).toBe(1);
      expect(terms?.computerSize).toBe(BYOK_TIERS[tier].computerSize);
      expect(isUnifiedPlanPrice(tier, "month", 99_999)).toBe(false);
      expect(isUnifiedPlanPrice(tier, "year", 99_999)).toBe(false);
      expect(planOnSale(tier)).toBe(false);
    }
  });

  it("keeps operator tariffs and limits, while a different upstream plan cannot change the catalog", () => {
    const config = dozoBillingConfiguration();
    config.kinds = { ...config.kinds, video: { multiple: 1.1 } };
    config.plans.max.limits.speech = 50;
    config.plans.pro.includedCreditCents = 900;
    config.plans.pro.monthlyPriceCents = 5500;
    config.plans.pro.annualPriceCents = 55000;
    config.plans.standard.monthlyPriceCents = 1800;
    config.plans.ultra = { ...config.plans.max, name: "Ultra" };
    const loaded = billingConfiguration({ BILLING_CONFIGURATION: JSON.stringify(config) });
    expect(loaded.kinds.video).toEqual({ multiple: 1.1 });
    expect(loaded.plans.max.limits.speech).toBe(50);
    expect(loaded.plans.ultra).toBeUndefined();
    expect(loaded.plans.standard.monthlyPriceCents).toBeNull();
    expect(loaded.plans.pro).toMatchObject({
      monthlyPriceCents: 4900, annualPriceCents: null, includedCreditCents: 0,
    });
    expect(() => billingConfiguration({ BILLING_CONFIGURATION: "{" })).toThrow(
      "Invalid BILLING_CONFIGURATION",
    );
  });

  it("retains the grandfathered prices, independently of which tiers are offered for purchase", () => {
    expect(byokTierPriceCents("standard", "month")).toBeNull();
    expect(byokTierPriceCents("standard", "year")).toBeNull();
    expect(byokTierPriceCents("pro", "month")).toBe(4900);
    expect(byokTierPriceCents("pro", "year")).toBeNull();
    expect(byokTierPriceCents("max", "month")).toBe(9900);
    expect(byokTierPriceCents("max", "year")).toBe(94800);
    expect(ByokTierSchema.options.filter(planOffered)).toEqual(["pro"]);
    expect(sandboxAllowanceHours(BYOK_TIERS.pro.computerAllowanceCents)).toBe(100);
    expect(sandboxAllowanceHours(BYOK_TIERS.max.computerAllowanceCents)).toBe(200);
  });

  it("never offers a model wallet for hosting searches, calls or meetings", async () => {
    const prisma = {
      $transaction: async () => { throw new Error("Unexpected customer charge"); },
    } as unknown as PrismaClient;
    const actor = { spaceId: "space", userId: "owner", botId: "bot", runId: "run", provider: "host" };
    for (const kind of ["web_search", "meeting", "telephony"] as const) {
      expect(customerPriceUsd(kind, 0.01)).toBe(0);
      expect(await fundableCreditMicros(prisma, kind, "org", actor.userId)).toBe(0n);
      await expect(reserveCredits(prisma, kind, "org", 0.01, actor))
        .rejects.toThrow(MODEL_UNPRICED_FOR_CREDITS_ERROR);
      if (kind === "web_search") {
        expect(await reserveWebSearch(prisma, "org", "lookup", 0.01, actor)).toBe("web_search:lookup");
      } else {
        const rate = minuteKindHourMicros(kind, 0.02);
        expect(rate).toBe(0);
        expect(await sessionFundedSeconds(prisma, kind, actor, rate)).toBeNull();
        expect(await sessionStartFunded(prisma, kind, actor, rate, 120)).toBe(true);
        expect(await holdSession(prisma, kind, "session", rate)).toBeNull();
      }
    }
    expect(customerPriceUsd("model", 1)).toBe(1);
    const service = billingConfiguration().kinds.paid_service;
    if (!("multiple" in service)) throw new Error("Paid services need a price multiple");
    expect(customerPriceUsd("paid_service", 2)).toBe(2 * service.multiple);
  });

  it.each(["meeting", "telephony"] as const)("ignores an old customer deadline for %s", async (kind) => {
    const scope = { spaceId: "space", userId: "member" };
    const now = new Date("2030-03-02T00:00:00Z");
    const old = {
      ...scope, hourlyPriceMicros: 360_000n, billedFrom: new Date(now.getTime() - 300_000),
      heldUntil: new Date(now.getTime() - 1000), endedAt: null, closedAt: null,
    };
    const session = { findUnique: async () => old };
    const prisma = {
      phoneCall: session, meetingSession: session,
      deploymentSettings: { findUnique: async () => ({ modelCreditsEnabled: true }) },
      space: { findUnique: async () => ({ organizationId: "org" }) },
    } as unknown as PrismaClient;
    const staleRate = Number(old.hourlyPriceMicros);
    expect(await sessionFundedSeconds(prisma, kind, scope, staleRate)).toBeNull();
    expect(await holdSession(prisma, kind, "id", staleRate, now)).toBeNull();
    expect(await sessionTimeLeft(prisma, kind, "id", 0, now)).toBeNull();
    expect(await sessionTimeLeft(prisma, kind, "id", staleRate, now)).toBeNull();
  });
});

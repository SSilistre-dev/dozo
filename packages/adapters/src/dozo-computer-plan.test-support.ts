import { BYOK_TIERS } from "@rakazo/contracts";

/** Provisioning on the operator's host still checks the Space's remaining plan time. */
export const unusedComputerPlan = {
  deploymentSettings: { findUnique: async () => ({ modelCreditsEnabled: true }) },
  space: { findUnique: async () => ({ organizationId: "payer" }) },
  organization: {
    findUnique: async () => ({
      modelCredits: { mode: "byok" },
      billing: {
        status: "active",
        byokTier: "pro",
        byokPriceCents: BYOK_TIERS.pro.monthlyPriceCents,
      },
    }),
  },
  dozoPlanQuota: { findMany: async () => [] },
  billingAuditEvent: { findMany: async () => [] },
  $queryRaw: async () => [],
};

import type { PrismaClient } from "@rakazo/db";
import { reconcileCreditPurchase, setPlanGrant } from "@rakazo/db";
import { onTestFinished } from "vitest";

/** A paid model top-up and a separate computer allowance in the isolated test database. */
export async function routineBudgets(system: PrismaClient, organizationId: string, userId: string) {
  const where = { id: "default" };
  const before = await system.deploymentSettings.findUnique({
    where,
    select: { modelCreditsEnabled: true },
  });
  if (!before?.modelCreditsEnabled) {
    await system.deploymentSettings.upsert({
      where,
      create: { ...where, modelCreditsEnabled: true },
      update: { modelCreditsEnabled: true },
    });
    onTestFinished(async () => {
      if (before) await system.deploymentSettings.update({ where, data: before });
      else await system.deploymentSettings.delete({ where });
    });
  }
  return {
    credit: () =>
      reconcileCreditPurchase(system, organizationId, { id: organizationId, amountCents: 500 }),
    hours: () =>
      setPlanGrant(system, {
        organizationId,
        grantedById: userId,
        tier: "pro",
        endsAt: new Date(Date.now() + 86_400_000),
      }),
  };
}

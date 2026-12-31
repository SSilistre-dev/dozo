import type { SandboxProvider } from "@rakazo/adapter-kit";
import type { ComputerTime, PlanLimitsByTier, PrismaClient } from "@rakazo/db";
import { legacyComputerAllowanceLeft, planHourMicros } from "@rakazo/db";
import { sandboxKindCapabilities } from "./sandbox-kind-capabilities.js";

type Deps = { prisma: PrismaClient; sandbox?: SandboxProvider | undefined };
type Machine = {
  id?: string | undefined;
  kind: string;
  ownConnection?: boolean | undefined;
  size?: string | null | undefined;
};

/** Even hosts that disable automatic idle sleep must keep enforcing billing checks. */
export async function computerBillingEnabled(prisma: Pick<PrismaClient, "deploymentSettings">) {
  const settings = await prisma.deploymentSettings.findUnique({
    where: { id: "default" },
    select: { modelCreditsEnabled: true },
  });
  return settings?.modelCreditsEnabled === true;
}

/** Time on the operator's machines counts too. Only the user's machines and connections are exempt. */
export function sandboxHourlyCostMicros(_sandbox: SandboxProvider | undefined, computer: Machine) {
  if (computer.ownConnection || sandboxKindCapabilities(computer.kind).runsOnUserMachine) return 0;
  return planHourMicros(computer.size);
}

export async function sandboxAllowance(
  deps: Deps,
  organizationId: string,
  now = new Date(),
  quotas?: PlanLimitsByTier,
) {
  return legacyComputerAllowanceLeft(deps.prisma, organizationId, now, quotas);
}

/** Recheck the whole organization's usage before wakeup, during a run and at grant expiry. */
export async function planComputerTimeLeft(
  deps: Deps,
  computer: Machine & { spaceId: string },
  now = new Date(),
): Promise<ComputerTime | null> {
  const rate = sandboxHourlyCostMicros(deps.sandbox, computer);
  if (!rate) return null;
  const space = await deps.prisma.space.findUnique({
    where: { id: computer.spaceId },
    select: { organizationId: true },
  });
  if (!space) return (await computerBillingEnabled(deps.prisma)) ? { usedUp: true, checkAt: now } : null;
  const allowance = await legacyComputerAllowanceLeft(deps.prisma, space.organizationId, now);
  if (!allowance) return null;
  const left = allowance.limitMicros - allowance.usedMicros;
  if (left <= 0) return { usedUp: true, checkAt: now };
  // Other machines may start, or the plan may change, before this one drains the pool.
  const rateNow = allowance.runningRate || rate;
  const check = now.getTime() + Math.min(10 * 60_000, Math.ceil((left * 3_600_000) / rateNow));
  const checkAt = new Date(Math.min(check, allowance.expiry?.getTime() ?? check));
  return { usedUp: false, checkAt };
}

export async function sandboxAllowanceUsedUp(deps: Deps, computer: Machine & { spaceId: string }) {
  return (await planComputerTimeLeft(deps, computer))?.usedUp === true;
}

/** A plan can expire before a hold, and a member's funded time can end before the plan. */
export function earlierComputerLimit(plan: ComputerTime | null, hold: ComputerTime | null) {
  if (!plan || hold?.usedUp) return hold;
  return !hold || plan.usedUp || plan.checkAt < hold.checkAt ? plan : hold;
}

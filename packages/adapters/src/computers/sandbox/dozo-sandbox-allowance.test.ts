import type { JobPublisher, SandboxProvider } from "@rakazo/adapter-kit";
import { SandboxAllowanceUsedError } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import {
  assertComputerStartFunded,
  assertComputerTimeLeft,
  billedComputerTimeLeft,
  computerTimeUsedUp,
  earlierComputerLimit,
  planComputerTimeLeft,
  recordBilledRunStart,
  sandboxAllowance,
  sandboxAllowanceUsedUp,
  sandboxDisplayedHourMicros,
  sandboxHourlyCostMicros,
  sandboxHourlyPriceMicros,
} from "./sandbox-billing.js";

const computer = { id: "one", spaceId: "space", userId: "owner", kind: "docker" };
const premium = { status: "active", byokTier: "pro", byokPriceCents: 4900 };
const now = new Date("2029-04-12T11:00:00Z");

function setup(metered = false) {
  const checks: { replaceKey: string; availableAt: Date }[] = [];
  const state = {
    enabled: true,
    billing: null as object | null,
    grant: null as { tier: string; endsAt: Date } | null,
    runs: [] as { kind: string; computerId: string; size?: string; hours: number; running: number;
      ownConnection?: boolean }[],
    space: true,
    holdUntil: null as Date | null,
    budget: null as number | null,
  };
  const prisma = {
    space: { findUnique: async () => state.space ? { organizationId: "payer" } : null },
    deploymentSettings: { findUnique: async () => ({ modelCreditsEnabled: state.enabled }) },
    organization: {
      findUnique: async () => ({
        billing: state.billing,
        dozoPlanGrant: state.grant,
        modelCredits: { mode: "byok", balanceMicros: 5_000_000n },
      }),
    },
    member: { findUnique: async () => ({ monthlyCreditBudgetCents: state.budget }) },
    dozoPlanQuota: { findMany: async () => [] },
    billingAccount: { findUnique: async () => state.billing },
    billingAuditEvent: { findMany: async () => [] },
    billingEntry: { aggregate: async () => ({ _sum: { amountMicros: null } }) },
    computerRun: {
      findFirst: async () => state.holdUntil && {
        heldUntil: state.holdUntil, hourlyPriceMicros: 200_000n, ownConnection: false,
      },
      createMany: async () => ({ count: 1 }),
      updateMany: async () => ({ count: 1 }),
      findMany: async () => [],
    },
    $queryRaw: async (sql: { sql?: string }) => sql.sql?.includes("computer_runs")
      ? state.runs : [{ modelCreditCapMicros: null }],
    $executeRaw: async () => 0,
  } as unknown as PrismaClient;
  const deps = {
    prisma,
    sandbox: {
      billsWhileRunning: () => metered,
      describe: () => ({ id: "docker" }),
    } as unknown as SandboxProvider,
    jobs: {
      enqueue: async (job: (typeof checks)[number]) => { checks.push(job); },
    } as unknown as JobPublisher,
  };
  return { state, deps, checks };
}

describe("Dozo hosted computer hours", () => {
  it.each([false, true])("gates starts and active runs regardless of metering (%s)", async (metered) => {
    const { state, deps, checks } = setup(metered);
    expect(sandboxHourlyPriceMicros(deps.sandbox, computer)).toBe(metered ? 200_000 : 0);
    expect(sandboxDisplayedHourMicros(deps.sandbox)).toBe(200_000);
    const start = () => assertComputerTimeLeft(deps, computer);
    await expect(start()).rejects.toBeInstanceOf(SandboxAllowanceUsedError);
    expect(await computerTimeUsedUp(deps, computer)).toBe(true);
    state.billing = premium;
    await start();
    state.holdUntil = new Date(Date.now() + 3_600_000);
    expect(await computerTimeUsedUp(deps, computer)).toBe(false);
    expect(checks).toHaveLength(1);
    expect(checks[0]?.replaceKey).toBe("computer.billing-hold:one");
    state.runs.push({ kind: "docker", computerId: "two", hours: 100, running: 1 });
    await expect(start()).rejects.toBeInstanceOf(SandboxAllowanceUsedError);
    expect(await computerTimeUsedUp(deps, computer)).toBe(true);
    expect(checks).toHaveLength(1);
    state.runs.length = 0;
    state.billing = { ...premium, status: "past_due" };
    await expect(start()).rejects.toBeInstanceOf(SandboxAllowanceUsedError);
    expect(await computerTimeUsedUp(deps, computer)).toBe(true);
    state.grant = { tier: "pro", endsAt: new Date(Date.now() + 60_000) };
    await start();
    expect(await billedComputerTimeLeft(deps, computer)).toEqual({
      usedUp: false, checkAt: state.grant.endsAt,
    });
    state.grant.endsAt = new Date(0);
    expect(await computerTimeUsedUp(deps, computer)).toBe(true);
    await expect(start()).rejects.toBeInstanceOf(SandboxAllowanceUsedError);
  });

  it.each([false, true])("starts and wakes on remaining hours during renewal (%s)", async (metered) => {
    const { deps, state, checks } = setup(metered);
    const end = new Date(now.getTime() - 13 * 60_000);
    const billing = {
      ...premium, subscriptionId: "sub_existing", cancelAtPeriodEnd: false,
      storePurchaseToken: metered ? "store" : null,
      currentPeriodStartsAt: new Date(end.getTime() - 30 * 86_400_000), currentPeriodEndsAt: end,
    };
    state.billing = billing;
    const run = { computerId: "other", kind: "docker", hours: 99, running: 0 };
    state.runs = [run];
    const expires = new Date(end.getTime() + 15 * 60_000);
    const start = () => assertComputerStartFunded(deps, { ...computer, homeKey: "home" }, "xlarge");
    const wake = () => assertComputerTimeLeft(deps, computer);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(now);
      await expect(start()).resolves.toBe(false);
      await wake();
      if (metered) {
        state.budget = 0;
        await expect(wake()).rejects.toBeInstanceOf(SandboxAllowanceUsedError);
        state.budget = null;
      }
      run.running = 1;
      expect(await computerTimeUsedUp(deps, computer)).toBe(false);
      expect(checks[0]?.availableAt).toEqual(expires);
      run.hours = 100;
      await expect(start()).rejects.toBeInstanceOf(SandboxAllowanceUsedError);
      await expect(wake()).rejects.toBeInstanceOf(SandboxAllowanceUsedError);
      expect(await computerTimeUsedUp(deps, computer)).toBe(true);
      run.hours = 99;
      vi.setSystemTime(expires);
      await expect(wake()).rejects.toBeInstanceOf(SandboxAllowanceUsedError);
      expect(await computerTimeUsedUp(deps, computer)).toBe(true);
      expect(checks).toHaveLength(1);
      state.billing = {
        ...billing, currentPeriodStartsAt: end, currentPeriodEndsAt: new Date(end.getTime() + 30 * 86_400_000),
      };
      run.hours = 15 / 60;
      await wake();
      expect((await planComputerTimeLeft(deps, computer, expires))?.usedUp).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retains the member budget on a metered host even with plan hours left", async () => {
    const { deps, state } = setup(true);
    state.billing = premium;
    state.budget = 0;
    await expect(assertComputerTimeLeft(deps, computer)).rejects.toBeInstanceOf(SandboxAllowanceUsedError);
    state.budget = 20;
    await assertComputerTimeLeft(deps, computer);
  });

  it("sets a billing alarm on an operator machine immediately after a run starts", async () => {
    const { deps, state, checks } = setup();
    state.billing = premium;
    await recordBilledRunStart(deps, { ...computer, providerRef: "machine" }, new Date());
    expect(checks).toHaveLength(1);
    expect(checks[0]?.replaceKey).toBe("computer.billing-hold:one");
    expect(checks[0]?.availableAt.getTime()).toBeGreaterThan(Date.now());
    state.billing = null;
    await recordBilledRunStart(deps, { ...computer, providerRef: "machine" }, new Date());
    expect(checks[1]!.availableAt.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("shares the budget across concurrent machines, honors sizes and ignores personal usage", async () => {
    const { deps, state } = setup();
    state.billing = premium;
    state.runs.push(
      { computerId: "one", kind: "docker", hours: 99, running: 1 },
      { computerId: "one", kind: "boat", size: "large", hours: 1, running: 0 },
      { computerId: "two", kind: "boat", size: "standard", hours: 1.9, running: 1 },
      { computerId: "personal", kind: "docker", hours: 400, running: 1, ownConnection: true },
      { computerId: "local", kind: "desktop", hours: 500, running: 1 },
    );
    const allowance = await sandboxAllowance(deps, "payer", now);
    expect(allowance?.costs).toEqual(new Map([["one", 19_900_000], ["two", 95_000]]));
    expect(allowance?.usedMicros).toBe(19_995_000);
    expect(await planComputerTimeLeft(deps, computer, now)).toEqual({
      usedUp: false, checkAt: new Date(now.getTime() + 72_000),
    });
    expect(sandboxHourlyCostMicros(deps.sandbox, { ...computer, size: "small" })).toBe(25_000);
    expect(sandboxHourlyCostMicros(deps.sandbox, { ...computer, size: "unknown" })).toBe(200_000);
  });

  it("exempts the owner's computer or personal connection and fails closed on a lost Space", async () => {
    const { deps, state } = setup(true);
    state.space = false;
    expect(await sandboxAllowanceUsedUp(deps, computer)).toBe(true);
    expect(await sandboxAllowanceUsedUp(deps, { ...computer, kind: "desktop" })).toBe(false);
    await assertComputerTimeLeft(deps, { ...computer, ownConnection: true });
    state.enabled = false;
    expect(await sandboxAllowanceUsedUp(deps, computer)).toBe(false);
    state.space = true;
    expect(await sandboxAllowance(deps, "payer")).toBeNull();
    expect(await sandboxAllowanceUsedUp(deps, computer)).toBe(false);
  });

  it("respects the earlier funding deadline and either stop decision", () => {
    const first = { usedUp: false, checkAt: now };
    const later = { usedUp: false, checkAt: new Date(now.getTime() + 1000) };
    const stop = { ...later, usedUp: true };
    expect(earlierComputerLimit(first, later)).toEqual(first);
    expect(earlierComputerLimit(later, first)).toEqual(first);
    expect(earlierComputerLimit(first, stop)).toEqual(stop);
    expect(earlierComputerLimit(stop, first)).toEqual(stop);
    expect(earlierComputerLimit(null, first)).toEqual(first);
  });
});

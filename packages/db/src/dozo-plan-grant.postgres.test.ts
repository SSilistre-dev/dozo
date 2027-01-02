import {
  BYOK_TIERS,
  CREDITS_SANDBOX_ALLOWANCE_PERCENT,
  SPEECH_ALLOWANCE_PERCENT,
  TRIAL_SANDBOX_ALLOWANCE_CENTS,
} from "@rakazo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncBillingSnapshot } from "./billing/billing.js";
import {
  computerStartFunded,
  computerTimeLeft,
  fundableComputerAllowance,
  legacyComputerAllowanceLeft,
} from "./billing/computer-holds.js";
import { planComputerSize } from "./billing/computer-sizes.js";
import {
  sandboxAllowancePlan,
  sandboxRunHours,
  speechAllowancePlan,
} from "./billing/dozo-allowance.js";
import { mediaPayer, serviceAllowance } from "./billing/dozo-service-allowance.js";
import { releaseMediaHold, reserveMediaHold, settleMediaHold } from "./billing/media-holds.js";
import {
  fundableCreditMicros,
  reconcileCreditPurchase,
  reserveCredits,
} from "./billing/model-credits.js";
import { sessionTimeLeft, settleSession } from "./billing/session-holds.js";
import type { PrismaClient } from "./database/client.js";
import { createDb } from "./database/client.js";
import { asSystem, runAsTenant } from "./database/row-security.js";
import {
  grantInForce,
  paidTierOf,
  planGrantOf,
  revokePlanGrant,
  setPlanGrant,
  tierInForce,
} from "./dozo-plan-grant.js";
import { SharedSpaceFullError, withSharedSpace } from "./dozo-shared-space.js";

// Runs on the branded tree only, against a migrated database: DATABASE_URL is the runtime login,
// which row security applies to. The fork's unit gate has no database and skips it.

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const DAY = 24 * 60 * 60 * 1000;
const MB = 1024 * 1024;

describePostgres("a plan granted by hand (PostgreSQL)", () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const userId = `plan-grant-user-${suffix}`;
  const adminId = `plan-grant-admin-${suffix}`;
  const organizations: string[] = [];
  let prisma: PrismaClient;
  let owner: PrismaClient;
  let close: () => Promise<void>;
  let files = 0;

  /** A new organization with a Space, on its own key and Free unless a subscription is given. */
  async function organization(subscription?: { status: string; byokTier: string }) {
    const id = `plan-grant-org-${suffix}-${organizations.length}`;
    organizations.push(id);
    await owner.organization.create({
      data: { id, name: "Acme", slug: id, createdAt: new Date() },
    });
    const spaceId = `${id}-space`;
    await owner.space.create({ data: { id: spaceId, organizationId: id, name: spaceId } });
    // Asks for the largest size, so what it reads is the largest its plan allows.
    const computerId = `${id}-computer`;
    await owner.computer.create({
      data: {
        id: computerId,
        spaceId,
        userId,
        scopeKey: computerId,
        homeKey: computerId,
        kind: "fake",
        size: "xlarge",
      },
    });
    await owner.modelCreditAccount.create({ data: { organizationId: id, mode: "byok" } });
    if (subscription)
      await owner.billingAccount.create({
        data: {
          organizationId: id,
          customerId: `customer-${id}`,
          byokPriceCents: 1000,
          ...subscription,
        },
      });
    return { id, spaceId, computerId, customerId: `customer-${id}` };
  }

  const grant = (organizationId: string, tier: "pro" | "max", days: number, note?: string) =>
    setPlanGrant(owner, {
      organizationId,
      tier,
      endsAt: new Date(Date.now() + days * DAY),
      grantedById: adminId,
      note,
    });

  /** What a request of the Space's own member reads: the computer allowance and the machine size. */
  const asMember =
    (spaceId: string) =>
    <T>(read: () => Promise<T>) =>
      runAsTenant({ spaceId, userId }, read);
  const allowance = (org: { id: string; spaceId: string }) =>
    asMember(org.spaceId)(async () => (await sandboxAllowancePlan(prisma, org.id))?.limitCents);
  const size = (org: { spaceId: string; computerId: string }) =>
    asMember(org.spaceId)(() => planComputerSize(prisma, org.computerId));

  const subscription = (tier: "pro" | "max" | null) =>
    tier
      ? {
          subscriptionId: "sub",
          subscriptionItemId: "item",
          priceId: "price",
          status: "active" as const,
          seats: 1,
          trialEndsAt: null,
          currentPeriodStartsAt: new Date(Date.now() - DAY),
          currentPeriodEndsAt: new Date(Date.now() + 29 * DAY),
          cancelAtPeriodEnd: false,
          endedAt: null,
          byokPlan: true,
          byokPriceCents: 1000,
          byokInterval: "month" as const,
          byokTier: tier,
        }
      : null;

  beforeAll(async () => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    owner = asSystem(db.prisma);
    const before = await owner.deploymentSettings.findUnique({ where: { id: "default" } });
    await owner.user.createMany({
      data: [userId, adminId].map((id) => ({
        id,
        name: id,
        email: `${id}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    });
    close = async () => {
      await owner.organization.deleteMany({ where: { id: { in: organizations } } });
      await owner.user.deleteMany({ where: { id: { in: [userId, adminId] } } });
      await owner.deploymentSettings.upsert({
        where: { id: "default" },
        create: { id: "default", modelCreditsEnabled: before?.modelCreditsEnabled ?? false },
        update: { modelCreditsEnabled: before?.modelCreditsEnabled ?? false },
      });
      await db.prisma.$disconnect();
      await db.pool.end();
    };
    await owner.deploymentSettings.upsert({
      where: { id: "default" },
      create: { id: "default", modelCreditsEnabled: true },
      update: { modelCreditsEnabled: true },
    });
  });

  afterAll(async () => {
    await close();
  });

  it("counts open and overlapping runs and only this payer's journal grants in the window", async () => {
    const here = await organization();
    const other = await organization();
    const now = new Date("2031-06-01T04:00:00Z");
    const since = new Date("2031-06-01T00:00:00Z");
    const before = new Date(since.getTime() - DAY);
    const at = (hours: number) => new Date(since.getTime() + hours * 3_600_000);
    const run = { kind: "docker", userId, computerId: here.computerId, spaceId: here.spaceId };
    await owner.computerRun.createMany({
      data: [
        { ...run, startedAt: before, endedAt: at(1) },
        { ...run, startedAt: at(2) },
        { ...run, computerId: other.computerId, spaceId: other.spaceId, startedAt: at(0) },
      ],
    });
    await owner.billingAuditEvent.createMany({
      data: [here, other, here].map((org, index) => ({
        kind: "computer_allowance_granted",
        source: `computer-allowance:${org.id}-${index}`,
        details: { amountCents: 40 + index, by: "operator" },
        organizationId: org.id,
        createdAt: index === 2 ? before : at(1),
      })),
    });
    await asMember(here.spaceId)(async () => {
      const plan = await sandboxAllowancePlan(prisma, here.id, now);
      expect(plan).toMatchObject({ since, limitCents: 40, extraCents: 40 });
      expect(await sandboxRunHours(prisma, here.id, since, now)).toMatchObject([
        { computerId: here.computerId, kind: "docker", hours: 3, running: 1 },
      ]);
    });
  });

  it("spends only the last paid month's remaining extra hours while a store renewal is late", async () => {
    const org = await organization({ status: "active", byokTier: "pro" });
    const other = await organization();
    const where = { organizationId: org.id };
    const since = new Date("2028-02-29T15:00:00Z");
    const end = new Date("2028-03-31T15:00:00Z");
    const during = new Date(end.getTime() + 6 * 60_000);
    const deadline = new Date(end.getTime() + 15 * 60_000);
    await owner.billingAccount.update({
      where,
      data: {
        subscriptionId: "apple_existing",
        storePurchaseToken: org.id,
        byokInterval: "year",
        currentPeriodStartsAt: new Date("2027-03-31T15:00:00Z"),
        currentPeriodEndsAt: end,
      },
    });
    const run = { spaceId: org.spaceId, userId, computerId: org.computerId, kind: "boat" };
    const first = since.getTime() + DAY;
    await owner.computerRun.create({
      data: { ...run, startedAt: new Date(first), endedAt: new Date(first + 100 * 3_600_000) },
    });
    await owner.billingAuditEvent.createMany({
      data: [
        { organizationId: other.id, createdAt: since },
        { ...where, createdAt: new Date(since.getTime() - 1) },
        { ...where, createdAt: since },
        { ...where, createdAt: new Date(end.getTime() - 1) },
        { ...where, createdAt: end },
      ].map((event, i) => ({
        ...event,
        kind: "computer_allowance_granted",
        source: `computer-allowance:${org.id}-${i}`,
        details: { amountCents: 10, by: "operator" },
      })),
    });
    const read = (at: Date) =>
      asMember(org.spaceId)(() => legacyComputerAllowanceLeft(prisma, org.id, at));
    expect(await read(end)).toMatchObject({
      limitMicros: 20_200_000,
      usedMicros: 20_000_000,
      remainingMicros: 200_000n,
      resetsAt: null,
      expiry: deadline,
    });
    await owner.computerRun.create({ data: { ...run, startedAt: end } });
    expect(await read(during)).toMatchObject({ usedMicros: 20_020_000, remainingMicros: 180_000n });
    expect(await computerTimeLeft(owner, org.computerId, during, 200_000)).toEqual({
      usedUp: false,
      checkAt: deadline,
    });
    expect(await read(deadline)).toMatchObject({ limitMicros: 0, remainingMicros: 0n });
    expect(await computerTimeLeft(owner, org.computerId, deadline, 200_000)).toEqual({
      usedUp: true,
      checkAt: deadline,
    });
    await owner.billingAccount.update({
      where,
      data: { currentPeriodStartsAt: end, currentPeriodEndsAt: new Date("2029-03-31T15:00:00Z") },
    });
    expect(await read(deadline)).toMatchObject({
      limitMicros: 20_100_000,
      usedMicros: 50_000,
      remainingMicros: 20_050_000n,
    });
    expect(await owner.billingEntry.count({ where })).toBe(0);
  });

  it("closes old call and meeting holds without new debt or a customer time limit", async () => {
    const org = await organization();
    const where = { organizationId: org.id };
    const { spaceId } = org;
    const bot = await owner.bot.create({
      data: {
        spaceId,
        userId,
        name: "Test",
        color: "ink",
        thread: { create: { spaceId, userId } },
      },
      include: { thread: true },
    });
    const billedFrom = new Date("2028-03-01T00:00:00Z");
    const heldUntil = new Date(billedFrom.getTime() + 10 * 60_000);
    const endedAt = new Date(billedFrom.getTime() + 15 * 60_000);
    const data = {
      spaceId,
      userId,
      botId: bot.id,
      billedFrom,
      heldUntil,
      hourlyPriceMicros: 360_000n,
    };
    const { id } = await owner.meetingSession.create({
      data: {
        ...data,
        provider: "test",
        platform: "zoom",
        status: "joined",
        externalId: org.id,
        expiresAt: endedAt,
      },
    });
    await owner.phoneCall.create({
      data: {
        ...data,
        id,
        threadId: bot.thread!.id,
        runId: "run",
        provider: "test",
        toNumber: "+14155550100",
        toLabel: "Test",
        goal: "Test",
        status: "connected",
        connectedAt: billedFrom,
        streamTokenHash: "test",
        maxSeconds: 3600,
      },
    });
    // A previous release reserved ten minutes of the meeting, but nothing for the call.
    const callId = `meeting:${id}`;
    const lotId = `lot:${id}`;
    await owner.modelCreditAccount.update({ where, data: { balanceMicros: 440_000n } });
    await owner.modelCreditLot.create({
      data: {
        ...where,
        id: lotId,
        amountMicros: 500_000n,
        availableMicros: 440_000n,
        usedMicros: 60_000n,
      },
    });
    await owner.billingEntry.create({
      data: {
        ...where,
        id: callId,
        source: `call:${callId}`,
        callId,
        kind: "meeting",
        amountMicros: -60_000n,
        fundedMicros: 60_000n,
        pending: true,
        reconciliationState: "pending",
        allocations: [{ lotId, amountMicros: "60000" }],
      },
    });
    for (const kind of ["meeting", "telephony"] as const) {
      expect(await sessionTimeLeft(owner, kind, id, 0, heldUntil)).toBeNull();
    }
    await owner.meetingSession.update({
      where: { id },
      data: { status: "ended", closedAt: endedAt },
    });
    await owner.phoneCall.update({ where: { id }, data: { status: "ended", endedAt } });
    for (const kind of ["meeting", "telephony"] as const) {
      await settleSession(owner, kind, id);
      await settleSession(owner, kind, id);
    }
    expect(await owner.billingEntry.findMany({ where })).toMatchObject([
      { id: callId, amountMicros: -60_000n, pending: false, reconciliationState: "complete" },
    ]);
    expect((await owner.modelCreditAccount.findUniqueOrThrow({ where })).balanceMicros).toBe(
      440_000n,
    );
    expect((await owner.phoneCall.findUniqueOrThrow({ where: { id } })).settledAt).toBeInstanceOf(
      Date,
    );
  });

  it("counts only eligible grants and starts each service at its first eligible grant", async () => {
    const { id: organizationId } = await organization();
    await owner.modelCreditAccount.update({ where: { organizationId }, data: { mode: "credits" } });
    const now = new Date();
    const email = `${organizationId}@example.test`;
    const grantFor = (daysAgo: number, creditCents: number, ...allowedKinds: string[]) => ({
      organizationId,
      email,
      creditCents,
      allowedKinds,
      appliedAt: new Date(now.getTime() - daysAgo * DAY),
    });
    const computer = grantFor(3, 500, "computer");
    const speech = grantFor(2, 200, "model", "speech");
    try {
      await owner.accessGrant.createMany({
        data: [grantFor(4, 900, "model"), computer, speech, grantFor(1, 100)],
      });
      expect(await sandboxAllowancePlan(owner, organizationId, now)).toMatchObject({
        since: computer.appliedAt,
        limitCents: 6 * CREDITS_SANDBOX_ALLOWANCE_PERCENT,
      });
      expect(await speechAllowancePlan(owner, organizationId, now)).toMatchObject({
        since: speech.appliedAt,
        limitMicros: 30_000n * BigInt(SPEECH_ALLOWANCE_PERCENT),
      });
    } finally {
      await owner.accessGrant.deleteMany({ where: { organizationId } });
    }
  });

  it("never turns a wallet top-up into computer hours, including after the paid plan runs out", async () => {
    const org = await organization();
    const scope = { spaceId: org.spaceId, userId };
    const where = { organizationId: org.id };
    const now = new Date();
    const price = 200_000;
    const topUp = { id: org.id, amountCents: 500 };
    await reconcileCreditPurchase(owner, org.id, topUp);
    expect(await computerStartFunded(owner, scope, price)).toBe(false);
    await owner.billingAccount.create({
      data: {
        ...where,
        customerId: org.customerId,
        status: "active",
        byokTier: "pro",
        byokPriceCents: 4900,
        currentPeriodStartsAt: new Date(now.getTime() - 6 * DAY),
        currentPeriodEndsAt: new Date(now.getTime() + 24 * DAY),
      },
    });
    expect(await computerStartFunded(owner, scope, price)).toBe(true);
    expect(await fundableComputerAllowance(owner, org.id, userId, now)).toMatchObject({
      fundsMicros: 20_000_000n,
    });
    const startedAt = new Date(now.getTime() - 100 * 3_600_000);
    await owner.computerRun.create({
      data: { ...scope, computerId: org.computerId, kind: "boat", startedAt },
    });
    expect((await legacyComputerAllowanceLeft(owner, org.id, now))?.remainingMicros).toBe(0n);
    expect(await computerStartFunded(owner, scope, price)).toBe(false);
    expect(await computerTimeLeft(owner, org.computerId, now, price)).toEqual({
      usedUp: true,
      checkAt: now,
    });
    await owner.billingAuditEvent.create({
      data: {
        ...where,
        kind: "computer_allowance_granted",
        source: `computer-allowance:${org.id}`,
        createdAt: now,
        details: { amountCents: 20, by: "operator" },
      },
    });
    expect((await fundableComputerAllowance(owner, org.id, userId, now))?.fundsMicros).toBe(
      200_000n,
    );
    expect((await computerTimeLeft(owner, org.computerId, now, price))?.usedUp).toBe(false);
    const end = new Date(now.getTime() + 3_600_000);
    expect((await computerTimeLeft(owner, org.computerId, end, price))?.usedUp).toBe(true);
    expect((await owner.modelCreditAccount.findUniqueOrThrow({ where })).balanceMicros).toBe(
      5_000_000n,
    );
    expect(await owner.billingEntry.count({ where: { ...where, kind: "computer" } })).toBe(0);
  });

  it("does not count a previously paid stretch against included time a second time", async () => {
    const org = await organization();
    const since = new Date("2030-08-01T00:00:00Z");
    const hour = 3_600_000;
    const startedAt = new Date(since.getTime() + hour);
    const billedFrom = new Date(startedAt.getTime() + hour);
    const endedAt = new Date(billedFrom.getTime() + hour);
    const callId = `computer:${org.computerId}:${startedAt.getTime()}:${billedFrom.getTime()}`;
    await owner.computerRun.create({
      data: {
        computerId: org.computerId,
        spaceId: org.spaceId,
        userId,
        kind: "boat",
        startedAt,
        endedAt,
        billedFrom,
        hourlyPriceMicros: 200_000n,
        settledAt: endedAt,
      },
    });
    await owner.billingEntry.create({
      data: {
        id: callId,
        callId,
        source: `call:${callId}`,
        organizationId: org.id,
        kind: "computer",
        amountMicros: -200_000n,
        fundedMicros: 200_000n,
      },
    });
    expect(await sandboxRunHours(owner, org.id, since, endedAt)).toMatchObject([
      { computerId: org.computerId, hours: 1, running: 0 },
    ]);
  });

  it("charges a guest's own media allowance and rechecks membership before a hold", async () => {
    const personal = await organization();
    const team = await organization();
    const createdAt = new Date();
    await owner.space.update({ where: { id: personal.spaceId }, data: { isDefault: true } });
    const actor = {
      spaceId: team.spaceId,
      userId: adminId,
      runId: "run",
      botId: "bot",
      provider: "test",
    };
    await owner.member.createMany({
      data: [
        { id: personal.id, organizationId: personal.id, userId: adminId, role: "owner", createdAt },
        { id: team.id, organizationId: team.id, userId: adminId, role: "guest", createdAt },
      ],
    });
    await owner.spaceMember.create({
      data: {
        id: team.id,
        spaceId: team.spaceId,
        organizationId: team.id,
        userId: adminId,
        createdAt,
      },
    });
    expect(await mediaPayer(owner, actor)).toBe(personal.id);
    await grant(personal.id, "pro", 3);
    await grant(team.id, "max", 3);
    const reserve = (payer: string, job: string) =>
      runAsTenant(actor, () => reserveMediaHold(prisma, "image", payer, job, 200_000, actor));
    expect(await runAsTenant(actor, () => mediaPayer(prisma, actor))).toBe(personal.id);
    await expect(reserve(team.id, team.id)).rejects.toThrow("paying account changed");
    await expect(reserve(personal.id, personal.id)).resolves.toBe(`media:${personal.id}`);
    await owner.spaceMember.delete({ where: { id: team.id } });
    await expect(reserve(personal.id, team.id)).rejects.toThrow("paying account changed");
    expect((await serviceAllowance(prisma, "video", personal.id))?.leftMicros).toBe(800_000n);
    expect((await serviceAllowance(prisma, "video", team.id))?.leftMicros).toBe(1_000_000n);
  });

  it("serializes concurrent image and video holds, corrections and release without minting AI credit", async () => {
    const org = await organization();
    const createdAt = new Date();
    await owner.member.create({
      data: { id: org.id, organizationId: org.id, userId, role: "owner", createdAt },
    });
    await owner.spaceMember.create({
      data: { id: org.id, spaceId: org.spaceId, organizationId: org.id, userId, createdAt },
    });
    const actor = { spaceId: org.spaceId, userId, runId: "run", botId: "bot", provider: "test" };
    const reserve = (kind: "image" | "video", id: string, micros: number) =>
      asMember(org.spaceId)(() => reserveMediaHold(prisma, kind, org.id, id, micros, actor));
    await expect(reserve("image", org.id, 1)).rejects.toThrow();
    await grant(org.id, "pro", 3);
    const attempts = await Promise.allSettled([
      reserve("image", `${org.id}-0`, 600_000),
      reserve("video", `${org.id}-1`, 600_000),
    ]);
    expect(attempts.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const winner = attempts.findIndex((result) => result.status === "fulfilled");
    const job = `${org.id}-${winner}`;
    expect(await reserve(winner === 0 ? "image" : "video", job, 600_000)).toBe(`media:${job}`);
    const left = async () => (await serviceAllowance(prisma, "image", org.id))?.leftMicros;
    expect(await left()).toBe(400_000n);
    await owner.$transaction((tx) => settleMediaHold(tx, job, 500_000));
    await owner.$transaction((tx) => settleMediaHold(tx, job, 500_000));
    expect(await left()).toBe(500_000n);
    await reserve("video", org.id, 500_000);
    expect(await left()).toBe(0n);
    await owner.$transaction((tx) => releaseMediaHold(tx, org.id));
    expect(await left()).toBe(500_000n);
    const where = { organizationId: org.id };
    expect((await owner.modelCreditAccount.findUniqueOrThrow({ where })).balanceMicros).toBe(0n);
    expect(await owner.modelCreditLot.count({ where })).toBe(0);
    expect(
      (await owner.billingEntry.aggregate({ where, _sum: { amountMicros: true } }))._sum
        .amountMicros,
    ).toBe(0n);
    expect(await owner.billingEntry.findUnique({ where: { id: `media:${job}` } })).toMatchObject({
      ...actor,
      organizationId: org.id,
      amountMicros: -500_000n,
      pending: false,
    });
    await owner.member.update({ where: { id: org.id }, data: { monthlyCreditBudgetCents: 50 } });
    await expect(reserve("image", `${org.id}-budget`, 1)).rejects.toMatchObject({
      code: "MEMBER_BUDGET_EXCEEDED",
    });
  });

  it("pays media from the plan alone, whatever the wallet holds", async () => {
    const org = await organization();
    const where = { organizationId: org.id };
    const createdAt = new Date();
    await owner.member.create({
      data: { id: org.id, ...where, userId, role: "owner", createdAt },
    });
    await owner.spaceMember.create({
      data: { id: org.id, spaceId: org.spaceId, ...where, userId, createdAt },
    });
    await grant(org.id, "pro", 3);
    const actor = { spaceId: org.spaceId, userId, runId: "run", botId: "bot", provider: "test" };
    const reserve = (
      kind: "image" | "video",
      callId: string,
      changed: Partial<typeof actor> = {},
    ) =>
      asMember(org.spaceId)(() =>
        reserveCredits(prisma, kind, org.id, 0.3, { ...actor, ...changed, callId }),
      );

    // The first hold of an organization that never had a wallet opens an empty one.
    await owner.modelCreditAccount.delete({ where });
    await expect(reserve("image", org.id)).resolves.toBe(org.id);
    expect((await owner.modelCreditAccount.findUniqueOrThrow({ where })).balanceMicros).toBe(0n);

    // One lot pays for anything, the other for model calls only. Neither counts for media.
    await reconcileCreditPurchase(owner, org.id, { id: `${org.id}-any`, amountCents: 500 });
    await reconcileCreditPurchase(owner, org.id, {
      id: `${org.id}-model`,
      amountCents: 40,
      allowedKinds: ["model"],
    });
    const fundable = () => fundableCreditMicros(owner, "image", org.id, userId);
    expect(await fundable()).toBe(700_000n);
    await reserve("video", `${org.id}-funded`);
    expect(await fundable()).toBe(400_000n);
    const lots = await owner.modelCreditLot.findMany({ where });
    expect(lots.map((lot) => lot.availableMicros).sort()).toEqual([400_000n, 5_000_000n]);
    expect((await owner.modelCreditAccount.findUniqueOrThrow({ where })).balanceMicros).toBe(
      5_400_000n,
    );

    // A retry is the same hold; a call id another job already used is refused.
    await expect(reserve("image", org.id)).resolves.toBe(org.id);
    await expect(reserve("video", org.id)).rejects.toThrow("Service attribution changed");
    await expect(reserve("image", org.id, { runId: "other" })).rejects.toThrow(
      "Service attribution changed",
    );
    await expect(reserve("image", org.id, { botId: "other" })).rejects.toThrow(
      "Service attribution changed",
    );
    expect(await fundable()).toBe(400_000n);
  });

  it("is read by a member's own request, which row security would otherwise empty", async () => {
    const org = await organization();
    expect(await allowance(org)).toBe(0);
    await grant(org.id, "pro", 3);
    expect(await allowance(org)).toBe(BYOK_TIERS.pro.computerAllowanceCents);
    expect(await size(org)).toBe(BYOK_TIERS.pro.computerSize);
    await grant(org.id, "max", 3);
    expect(await allowance(org)).toBe(BYOK_TIERS.max.computerAllowanceCents);
  });

  it("ends at its date and when taken back: no computer, the first plan's size", async () => {
    const org = await organization();
    await grant(org.id, "max", 3);
    expect(await allowance(org)).toBe(BYOK_TIERS.max.computerAllowanceCents);
    await owner.dozoPlanGrant.update({
      where: { organizationId: org.id },
      data: { endsAt: new Date(Date.now() - 1000) },
    });
    expect(await allowance(org)).toBe(0);
    expect(await size(org)).toBe("standard");
    await grant(org.id, "pro", 3);
    expect(await allowance(org)).toBe(BYOK_TIERS.pro.computerAllowanceCents);
    await expect(revokePlanGrant(owner, org.id)).resolves.toBe(true);
    expect(await allowance(org)).toBe(0);
    await expect(revokePlanGrant(owner, org.id)).resolves.toBe(false);
  });

  it("is left in place by a subscription sync, and carries the plan when the subscription ends", async () => {
    const org = await organization({ status: "active", byokTier: "pro" });
    await grant(org.id, "max", 10, "press");
    const stored = await owner.dozoPlanGrant.findUniqueOrThrow({
      where: { organizationId: org.id },
    });
    const inForce = async () => {
      const row = await owner.organization.findUniqueOrThrow({
        where: { id: org.id },
        select: { billing: true, dozoPlanGrant: true },
      });
      return tierInForce(paidTierOf(row.billing), row.dozoPlanGrant);
    };
    expect(await inForce()).toBe("max");

    // A webhook delivering the same subscription, a change of tier, and the subscription ending.
    for (const tier of ["pro", "max", null] as const) {
      await syncBillingSnapshot(owner, org.customerId, async () => subscription(tier));
      await expect(
        owner.dozoPlanGrant.findUniqueOrThrow({ where: { organizationId: org.id } }),
      ).resolves.toEqual(stored);
      expect(await inForce()).toBe("max");
    }
    // The subscription is gone and the grant still gives its plan.
    expect(await allowance(org)).toBe(BYOK_TIERS.max.computerAllowanceCents);

    await owner.dozoPlanGrant.update({
      where: { organizationId: org.id },
      data: { tier: "pro" },
    });
    expect(await inForce()).toBe("pro");
    await syncBillingSnapshot(owner, org.customerId, async () => subscription("max"));
    expect(await inForce()).toBe("max");
    expect(await allowance(org)).toBe(BYOK_TIERS.max.computerAllowanceCents);
  });

  it("raises a trial's allowance, a cancelled trial's too, and does not lower a credit plan's", async () => {
    const trial = await organization({ status: "trialing", byokTier: "pro" });
    expect(await allowance(trial)).toBe(TRIAL_SANDBOX_ALLOWANCE_CENTS);
    await grant(trial.id, "max", 3);
    expect(await allowance(trial)).toBe(
      Math.max(TRIAL_SANDBOX_ALLOWANCE_CENTS, BYOK_TIERS.max.computerAllowanceCents),
    );
    await revokePlanGrant(owner, trial.id);
    await owner.billingAccount.update({
      where: { organizationId: trial.id },
      data: { cancelAtPeriodEnd: true },
    });
    expect(await allowance(trial)).toBe(0);
    await grant(trial.id, "pro", 3);
    expect(await allowance(trial)).toBe(BYOK_TIERS.pro.computerAllowanceCents);

    const monthly = await organization({ status: "active", byokTier: "pro" });
    await owner.billingAccount.update({
      where: { organizationId: monthly.id },
      data: { byokTier: null, byokPriceCents: null, creditAmountCents: 1_000_000 },
    });
    await owner.modelCreditAccount.update({
      where: { organizationId: monthly.id },
      data: { mode: "credits" },
    });
    const before = await allowance(monthly);
    expect(before).toBeGreaterThan(BYOK_TIERS.max.computerAllowanceCents);
    await grant(monthly.id, "max", 3);
    expect(await allowance(monthly)).toBe(before);
  });

  it("gives the shared space of the plan in force", async () => {
    const org = await organization();
    const add = (bytes: number) =>
      runAsTenant({ spaceId: org.spaceId, userId }, () =>
        withSharedSpace(prisma, org.spaceId, (tx) =>
          tx.artifact.create({
            data: {
              spaceId: org.spaceId,
              userId,
              name: `file-${files}`,
              mimeType: "text/plain",
              size: bytes,
              hash: "hash",
              storageKey: `plan-grant-${suffix}-${files++}`,
            },
          }),
        ),
      );
    await add(400 * MB);
    await expect(add(200 * MB)).rejects.toBeInstanceOf(SharedSpaceFullError);
    await grant(org.id, "pro", 3);
    await expect(add(200 * MB)).resolves.toBeDefined();
    await revokePlanGrant(owner, org.id);
    await expect(add(1)).rejects.toBeInstanceOf(SharedSpaceFullError);
  });

  it("is replaced by a new grant, one row per organization", async () => {
    const org = await organization();
    await grant(org.id, "pro", 3, "first");
    await grant(org.id, "max", 9);
    expect(await owner.dozoPlanGrant.count({ where: { organizationId: org.id } })).toBe(1);
    const row = await owner.dozoPlanGrant.findUniqueOrThrow({
      where: { organizationId: org.id },
    });
    expect(row).toMatchObject({ tier: "max", grantedById: adminId, note: null });
    expect(grantInForce(await planGrantOf(owner, org.id))?.tier).toBe("max");
  });

  it("goes with its organization, and loses only the name of an admin whose account goes", async () => {
    const org = await organization();
    await grant(org.id, "pro", 3);
    await owner.user.create({
      data: {
        id: `${adminId}-gone`,
        name: "Gone",
        email: `${adminId}-gone@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await owner.dozoPlanGrant.update({
      where: { organizationId: org.id },
      data: { grantedById: `${adminId}-gone` },
    });
    await owner.user.delete({ where: { id: `${adminId}-gone` } });
    await expect(
      owner.dozoPlanGrant.findUniqueOrThrow({ where: { organizationId: org.id } }),
    ).resolves.toMatchObject({ tier: "pro", grantedById: null });
    await owner.organization.delete({ where: { id: org.id } });
    expect(await owner.dozoPlanGrant.count({ where: { organizationId: org.id } })).toBe(0);
  });
});

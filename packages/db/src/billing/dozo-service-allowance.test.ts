import { describe, expect, it } from "vitest";
import type { Prisma } from "../database/client.js";
import {
  isPlanService,
  reservePlanService,
  serviceAllowance,
  settlePlanService,
} from "./dozo-service-allowance.js";
import { settleCreditsTx } from "./model-credits.js";

const now = new Date("2030-03-20T10:00:00Z");
const scope = { userId: "member", spaceId: "space" };

function fixture() {
  const writes: unknown[] = [];
  const reads: unknown[] = [];
  const state = { enabled: true, offset: true, organizationId: "org" };
  const tx = {
    space: { findUnique: async () => ({ organizationId: state.organizationId }) },
    organization: {
      findUnique: async () => ({
        modelCredits: { mode: "byok" },
        dozoPlanGrant: { tier: "pro", endsAt: new Date("2030-04-01T00:00:00Z") },
      }),
    },
    deploymentSettings: { findUnique: async () => ({ modelCreditsEnabled: state.enabled }) },
    billingAuditEvent: { findMany: async () => [] },
    dozoPlanQuota: { findMany: async () => [] },
    billingEntry: {
      aggregate: async ({ where }: { where: unknown }) => {
        reads.push(where);
        return { _sum: { amountMicros: -100_000n } };
      },
      create: async (args: unknown) => {
        writes.push(args);
      },
      update: async (args: unknown) => {
        writes.push(args);
      },
      updateMany: async (args: unknown) => {
        writes.push(args);
        return { count: state.offset ? 1 : 0 };
      },
    },
    $queryRaw: async (sql: TemplateStringsArray) =>
      sql.join("").includes("speech_costs") ? [{ spent: 700_000n }] : [],
  } as unknown as Prisma.TransactionClient;
  return { tx, writes, reads, state };
}

describe("Dozo service reservations", () => {
  it("keeps purchased model credits, meetings and paid services out of the plan pools", () => {
    expect(
      ["model", "meeting", "paid_service", "telephony", "web_search"].filter(isPlanService),
    ).toEqual([]);
    expect(["speech", "computer", "image", "video"].filter(isPlanService)).toHaveLength(4);
  });

  it("can close and refund an old session hold without taking extra customer credit", async () => {
    const account = { balanceMicros: 750_000n };
    const lot = {
      id: "purchase",
      amountMicros: 1_000_000n,
      availableMicros: 750_000n,
      usedMicros: 250_000n,
      expiredMicros: 0n,
    };
    const entry = {
      id: "meeting:old",
      organizationId: "org",
      kind: "meeting",
      pending: true,
      amountMicros: -250_000n,
      fundedMicros: 250_000n,
      unbilledMicros: 0n,
      allocations: [{ lotId: lot.id, amountMicros: "250000" }],
    };
    const tx = {
      $queryRaw: async () => [],
      billingEntry: {
        findUnique: async () => ({ ...entry }),
        update: async ({ data }: { data: object }) => Object.assign(entry, data),
      },
      modelCreditAccount: {
        findUniqueOrThrow: async () => account,
        update: async ({ data }: { data: { balanceMicros: { increment: bigint } } }) => {
          account.balanceMicros += data.balanceMicros.increment;
        },
      },
      modelCreditLot: {
        aggregate: async () => ({ _sum: { availableMicros: lot.availableMicros } }),
        findMany: async () => [],
        findUniqueOrThrow: async () => ({ ...lot }),
        update: async ({ data }: { data: object }) => Object.assign(lot, data),
      },
    } as unknown as Prisma.TransactionClient;
    await settleCreditsTx(tx, entry.id, 0.5);
    expect(entry).toMatchObject({ pending: false, amountMicros: -250_000n });
    expect(account.balanceMicros).toBe(750_000n);
    await settleCreditsTx(tx, entry.id, 0.1, true);
    expect(entry).toMatchObject({ amountMicros: -100_000n, fundedMicros: 100_000n });
    expect(account.balanceMicros).toBe(900_000n);
    expect(lot.availableMicros).toBe(900_000n);
    await settleCreditsTx(tx, entry.id, 0.5, true);
    expect(account.balanceMicros).toBe(900_000n);
  });

  it("counts prior speech costs, pending holds and corrections only in the organization's window", async () => {
    const { tx, reads, state } = fixture();
    const speech = await serviceAllowance(tx, "speech", "org", now);
    expect(speech?.limitMicros).toBe(9_800_000n);
    expect(speech?.leftMicros).toBe(9_000_000n);
    const computer = await serviceAllowance(tx, "computer", "org", now);
    expect(computer?.leftMicros).toBe(19_900_000n);
    expect(reads).toEqual(
      ["speech", "computer"].map((kind) => ({
        organizationId: "org",
        callId: { not: null },
        kind: { in: [kind] },
        ...(kind === "computer" && { fundedMicros: 0n }),
        createdAt: { gte: new Date("2030-03-01T00:00:00Z") },
      })),
    );
    state.enabled = false;
    expect(await serviceAllowance(tx, "speech", "org", now)).toBeNull();
  });

  it("cannot create spendable credit or cover a missing owner, wrong payer or over-limit hold", async () => {
    const { tx, writes, state } = fixture();
    const reserve = (amount: bigint, owner?: Partial<typeof scope>) =>
      reservePlanService(tx, "speech", "org", owner, "voice", amount, now);
    await expect(reserve(1n)).rejects.toThrow("Missing service owner");
    await expect(reserve(1n, { spaceId: "space" })).rejects.toThrow("Missing service owner");
    state.organizationId = "other";
    await expect(reserve(1n, scope)).rejects.toThrow("paying account changed");
    state.organizationId = "org";
    await expect(reserve(9_000_001n, scope)).rejects.toThrow();
    expect(writes).toEqual([]);
    await reserve(9_000_000n, scope);
    expect(writes).toEqual([
      {
        data: {
          organizationId: "org",
          source: "dozo-allowance:voice",
          amountMicros: 9_000_000n,
          kind: "speech",
          createdAt: now,
        },
      },
    ]);
  });

  it("corrects only a matching offset and debit together, preserving unrelated wallet entries", async () => {
    const { tx, writes, state } = fixture();
    const entry = { id: "voice", organizationId: "org", fundedMicros: 0n, kind: "speech" };
    expect(await settlePlanService(tx, { ...entry, kind: "model" }, -50n)).toBe(false);
    expect(await settlePlanService(tx, { ...entry, fundedMicros: 100n }, -50n)).toBe(false);
    expect(writes).toEqual([]);
    expect(await settlePlanService(tx, entry, -50n)).toBe(true);
    expect(writes).toEqual([
      {
        where: {
          source: "dozo-allowance:voice",
          organizationId: "org",
          kind: "speech",
          callId: null,
        },
        data: { amountMicros: 50n },
      },
      { where: { id: "voice" }, data: { pending: false, amountMicros: -50n } },
    ]);
    state.offset = false;
    expect(await settlePlanService(tx, entry, 0n)).toBe(false);
    expect(writes).toHaveLength(3);
  });
});

import type { MediaGenerationProvider } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { runAsTenant } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { hostedMediaBilling } from "./media-usage.js";
import { MEDIA_REFUSALS } from "./media-usage.prompt.js";

const run = { spaceId: "team", userId: "artist", id: "run", botId: "bot" };
const creditPurchase = /\b(?:add credits|billing|top[ -]?up|buy|purchase)\b/i;
const provider = {
  id: "drawing",
  prices: { imageMicros: 200_000, videoMicros: 500_000 },
} as unknown as MediaGenerationProvider;

function setup() {
  const state = {
    billing: null as object | null,
    grant: null as { tier: string; endsAt: Date } | null,
    enabled: true,
    role: "member" as string | null,
    legacy: 0n,
    spent: 0n,
    credits: 0n,
  };
  const entries: Record<string, unknown>[] = [];
  const prisma = {
    deploymentSettings: { findUnique: async () => ({ modelCreditsEnabled: state.enabled }) },
    spaceMember: {
      findUnique: async () => state.role && { member: { organizationId: "host", role: state.role } },
    },
    member: { findMany: async () => [{ organizationId: "personal", role: "owner" }] },
    organization: {
      findUnique: async () => ({
        modelCredits: { mode: "byok", balanceMicros: state.credits },
        billing: state.billing,
        dozoPlanGrant: state.grant,
      }),
    },
    billingAccount: { findUnique: async () => state.billing },
    billingEntry: {
      aggregate: async ({ where }: { where: { kind: { in: string[] } } }) => {
        expect(where.kind.in).toEqual(["image", "video"]);
        return { _sum: { amountMicros: -state.spent } };
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        entries.push(data);
        return data;
      },
    },
    $queryRaw: async (sql: TemplateStringsArray) => {
      if (sql.join("").includes("media_charges")) return [{ spent: state.legacy }];
      // A funded wallet can take the upstream single-lot shortcut. It must never pay for media.
      if (sql.join("").includes("INSERT INTO model_credit_entries")) {
        entries.push({ source: "wallet" });
        return [{ id: "media:job" }];
      }
      if (sql.join("").includes("hasExistingCall"))
        return [{ lotsClean: true, balanceMicros: state.credits, firstLotId: "credit",
          firstLotAvailable: state.credits, hasExistingCall: false }];
      return [];
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  } as unknown as PrismaClient;
  const media = hostedMediaBilling(prisma, { provider, record: { kind: "hosted" } }, run)!;
  return { state, media, prisma, entries };
}

describe("hosted media billing", () => {
  it("keeps a personal connection off the operator account and an unbilled server unmetered", async () => {
    const { prisma, state, media } = setup();
    const record = { kind: "connection" as const, connectionId: "mine", model: "mine" };
    expect(hostedMediaBilling(prisma, { provider, record }, run)).toBeUndefined();
    state.enabled = false;
    expect(await media.price("video")).toEqual({ hold: null });
  });

  it("refuses Free and a trial before submission and never spends AI credit instead", async () => {
    const { state, media, entries } = setup();
    state.credits = 20_000_000n;
    const free = await media.price("image");
    expect(free).toEqual({ error: MEDIA_REFUSALS.limit("image") });
    expect(free).toMatchObject({ error: expect.not.stringMatching(creditPurchase) });
    state.billing = { status: "trialing", byokTier: "max", byokPriceCents: 9900 };
    expect(await media.price("video")).toEqual({ error: MEDIA_REFUSALS.trial });
    state.grant = { tier: "max", endsAt: new Date(Date.now() + 60_000) };
    expect(await media.price("video")).toEqual({ hold: { organizationId: "host", micros: 500_000 } });
    state.grant.endsAt = new Date(0);
    expect(await media.price("image")).toEqual({ error: MEDIA_REFUSALS.trial });
    expect(entries).toEqual([]);
  });

  it("counts outstanding and old charges against one pool, including edit inputs and video quotes", async () => {
    const { state, media } = setup();
    state.billing = { status: "active", byokTier: "pro", byokPriceCents: 4900 };
    state.spent = 300_000n;
    state.legacy = 100_000n;
    expect(await media.price("image", 2)).toEqual({ hold: { organizationId: "host", micros: 600_000 } });
    expect(await media.price("image", 3)).toEqual({ error: MEDIA_REFUSALS.limit("image") });
    expect(await media.price("video", 0, 600_001)).toEqual({ error: MEDIA_REFUSALS.limit("video") });
    state.spent = 1_000_000n;
    expect(await media.price("video")).toEqual({ error: MEDIA_REFUSALS.limit("video") });
  });

  it("reserves in a guest's own organization, with the actual caller and generation on the debit", async () => {
    const { state, media, entries } = setup();
    state.grant = { tier: "pro", endsAt: new Date(Date.now() + 60_000) };
    state.role = "guest";
    await runAsTenant(run, async () => {
      const result = await media.price("image");
      if (!("hold" in result) || !result.hold) throw new Error("Missing image hold");
      expect(result.hold.organizationId).toBe("personal");
      expect(await media.reserve("job", "image", result.hold)).toBeUndefined();
    });
    expect(entries).toMatchObject([
      { organizationId: "personal", source: "dozo-allowance:media:job", amountMicros: 200_000n },
      { organizationId: "personal", userId: "artist", runId: "run", spaceId: "team", botId: "bot",
        callId: "media:job", kind: "image", amountMicros: -200_000n, pending: true, fundedMicros: 0n },
    ]);
  });

  it("rejects a stale price after a concurrent hold or a change in the payer", async () => {
    const { state, media, entries } = setup();
    state.billing = { status: "active", byokTier: "pro", byokPriceCents: 4900 };
    state.credits = 40_000_000n;
    const result = await media.price("video");
    if (!("hold" in result) || !result.hold) throw new Error("Missing video hold");
    state.spent = 600_000n;
    const refused = await media.reserve("job", "video", result.hold);
    expect(refused).toEqual({ error: MEDIA_REFUSALS.balance("video") });
    expect(refused).toMatchObject({ error: expect.not.stringMatching(creditPurchase) });
    state.spent = 0n;
    state.role = "guest";
    expect(await media.reserve("job", "video", result.hold)).toEqual({ error: "The paying account changed" });
    state.role = null;
    expect(await media.price("image")).toEqual({ error: MEDIA_REFUSALS.unavailable });
    expect(entries).toHaveLength(0);
  });

  it("refuses another tenant or user even if the stored membership still exists", async () => {
    const { media, state } = setup();
    state.billing = { status: "active", byokTier: "max", byokPriceCents: 9900 };
    for (const tenant of [{ ...run, spaceId: "other" }, { ...run, userId: "other" }]) {
      const result = await runAsTenant(tenant, () => media.price("image"));
      expect(result).toEqual({ error: MEDIA_REFUSALS.unavailable });
    }
  });
});

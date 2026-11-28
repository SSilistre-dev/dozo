import { ORPCError } from "@orpc/server";
import type { PlanLimitBilling, PlanLimitCopy } from "@rakazo/contracts";
import { PLAN_LIMIT_CODES, planLimitNotice, planLimitOf } from "@rakazo/contracts";
import { ComputerLimitError, SharedSpaceFullError, SpaceLimitError } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { PlanComingSoonError, PlanNotOfferedError } from "./dozo-billing.js";
import { handleRpcError } from "./rpc-errors.js";

// Runs on the branded tree only: the codes and the table exist once the brand rules are applied.

/** The clients pass translated copy; here each sentence is its own key, so the pick is visible. */
const copy = new Proxy({} as PlanLimitCopy, {
  get: (_, key) => (key === "upgradeTo" ? (plan: string) => `upgradeTo ${plan}` : String(key)),
});

/** What a client receives for a refusal: the RPC error the server's translation throws. */
function answer(error: Error): ORPCError<string, unknown> {
  try {
    handleRpcError(error, ["test"]);
  } catch (thrown) {
    if (thrown instanceof ORPCError) return thrown;
  }
  throw new Error("no RPC error");
}

const offers = [
  {
    tier: "pro",
    name: "Premium",
    monthlyPriceCents: 4900,
    annualPriceCents: null,
    computerSize: "large",
    computerHours: 100,
  },
  {
    tier: "max",
    name: "Premium Plus",
    monthlyPriceCents: 9900,
    annualPriceCents: null,
    computerSize: "large",
    computerHours: 200,
  },
] satisfies PlanLimitBilling["byokTiers"];
const free: PlanLimitBilling = {
  canManage: true,
  byokTier: "standard",
  byokTiers: offers,
  funding: "byok",
  state: "none",
};
const member: PlanLimitBilling = { ...free, canManage: false };
type Offer = NonNullable<PlanLimitBilling["byokTiers"]>[number];
const [premiumOffer, plusOffer] = offers as [Offer, Offer];
/** Free while Premium is shown but not sold, as the server sends it now. */
const freeSoon: PlanLimitBilling = {
  ...free,
  byokTiers: [{ ...premiumOffer, comingSoon: true }],
};

describe("a plan that is not on sale is never offered as the way out", () => {
  it("Free gets no Upgrade for a computer, and a full space says to delete files", () => {
    expect(planLimitNotice("computer_not_in_plan", freeSoon, copy)).toEqual({
      code: "computer_not_in_plan",
      text: "computerNotInPlan",
      action: null,
    });
    expect(planLimitNotice("shared_space_full", freeSoon, copy)).toEqual({
      code: "shared_space_full",
      text: "sharedSpaceFullTop",
      action: null,
    });
    expect(planLimitNotice("shared_space_full", { ...freeSoon, canManage: false }, copy)).toEqual({
      code: "shared_space_full",
      text: "sharedSpaceFullTop",
      action: null,
    });
  });

  it("the next plan on sale is offered, past one that is coming soon", () => {
    const billing: PlanLimitBilling = {
      ...free,
      byokTiers: [{ ...premiumOffer, comingSoon: true }, plusOffer],
    };
    expect(planLimitNotice("computer_not_in_plan", billing, copy)?.action).toEqual({
      kind: "upgrade",
      label: "upgrade",
      startsPaidPlan: true,
    });
  });
});

describe("a server refusal reaches the client with its stable code and maps to a notice", () => {
  it("shared space full: Upgrade for the owner, ask the owner for a member", () => {
    const sent = answer(new SharedSpaceFullError());
    expect(sent.code).toBe(PLAN_LIMIT_CODES.sharedSpaceFull);
    const limit = planLimitOf(sent);
    expect(limit).toBe("shared_space_full");
    expect(planLimitNotice(limit ?? "shared_space_full", free, copy)).toEqual({
      code: "shared_space_full",
      text: "sharedSpaceFullUpgrade",
      action: { kind: "upgrade", label: "upgrade", startsPaidPlan: true },
    });
    expect(planLimitNotice("shared_space_full", member, copy)).toEqual({
      code: "shared_space_full",
      text: "sharedSpaceFullAskOwner",
      action: null,
    });
  });

  it("Space count: its own code and sentence, no upgrade (the limit is not a plan's)", () => {
    const sent = answer(new SpaceLimitError());
    // Upstream's client-error-mapping test expects code BAD_REQUEST; here only the code differs.
    expect(sent.code).toBe(PLAN_LIMIT_CODES.spaceLimit);
    expect(sent.status).toBe(400);
    expect(sent.message).toBe("Space limit reached");
    expect(planLimitNotice(planLimitOf(sent) ?? "computer_hours", free, copy)).toEqual({
      code: "space_limit_reached",
      text: "spaceLimit",
      action: null,
    });
  });

  it("per-user computers: its own code and sentence, no upgrade", () => {
    const sent = answer(new ComputerLimitError(3));
    expect(sent.code).toBe(PLAN_LIMIT_CODES.computerLimit);
    expect(sent.status).toBe(400);
    expect(sent.message).toBe("User computer limit (3) reached");
    expect(planLimitNotice(planLimitOf(sent) ?? "computer_hours", free, copy)).toEqual({
      code: "computer_limit_reached",
      text: "computerLimit",
      action: null,
    });
  });

  it("a checkout of the free plan: a plain sentence, no action", () => {
    const sent = answer(new PlanNotOfferedError());
    expect(sent.code).toBe(PLAN_LIMIT_CODES.planNotOffered);
    expect(planLimitNotice(planLimitOf(sent) ?? "computer_hours", free, copy)).toEqual({
      code: "plan_not_offered",
      text: "planNotOffered",
      action: null,
    });
  });

  it("a checkout or plan change of a plan not on sale: a plain sentence, no action", () => {
    const sent = answer(new PlanComingSoonError());
    expect(sent.code).toBe(PLAN_LIMIT_CODES.planComingSoon);
    expect(sent.status).toBe(400);
    expect(planLimitNotice(planLimitOf(sent) ?? "computer_hours", free, copy)).toEqual({
      code: "plan_coming_soon",
      text: "planComingSoon",
      action: null,
    });
  });
});

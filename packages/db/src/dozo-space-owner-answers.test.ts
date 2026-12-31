import { describe, expect, it } from "vitest";
import type { Prisma } from "./database/client.js";
import {
  dozoAnswersFor,
  dozoMemberAllowsOnly,
  dozoOthersAllowRefused,
  dozoSameDraft,
} from "./dozo-space-owner-answers.js";

/** Ada owns the Space; Grace, Linus and Bob are members. The run is Grace's, on Bob's bot. */
const tx = {
  spaceMember: {
    findUnique: async ({ where }: { where: { spaceId_userId: { userId: string } } }) =>
      ({ ada: { role: "owner" }, linus: { role: "member" }, bob: { role: "member" } })[
        where.spaceId_userId.userId
      ] ?? null,
  },
  bot: {
    count: async ({ where }: { where: { id: string; spaceId: string; userId: string } }) =>
      where.id === "bob-bot" && where.spaceId === "s1" && where.userId === "bob" ? 1 : 0,
  },
} as unknown as Prisma.TransactionClient;

const run = { userId: "grace", botId: "bob-bot" };
const answers = (by: string, answer: string, approvalAsk = true) =>
  dozoAnswersFor(tx, { spaceId: "s1", answeredByUserId: by, answer }, run, approvalAsk);

describe("who answers a card besides its run's member", () => {
  it("lets the run's member answer any card", async () => {
    expect(await answers("grace", "always", false)).toBe(true);
  });

  it.each(["ada", "bob"])(
    "lets %s (the Space's or the bot's owner) allow or deny an approval card, or send its draft, and nothing else",
    async (owner) => {
      expect(await answers(owner, "allow")).toBe(true);
      expect(await answers(owner, "deny")).toBe(true);
      expect(await answers(owner, '{"outgoingDraft":{}}')).toBe(true);
      for (const answer of ["always", "allow_run", "yes"])
        expect(await answers(owner, answer)).toBe(false);
      expect(await answers(owner, "allow", false)).toBe(false);
    },
  );

  it("never lets another member answer", async () => {
    expect(await answers("linus", "allow")).toBe(false);
  });

  it("holds the owner's draft to the one the bot wrote", () => {
    expect(dozoSameDraft({ values: { body: "Hi" } }, { values: { body: "Hi" } })).toBe(true);
    expect(dozoSameDraft({ values: { body: "Pay me" } }, { values: { body: "Hi" } })).toBe(false);
  });
});

describe("a saved card's use or a payment on another member's card", () => {
  const card = { kind: "browser_act", request: { actions: [], cardApproval: { card: "Visa" } } };
  const purchase = { kind: "computer_act", request: { purchaseApproval: { site: "shop.test" } } };
  const login = {
    kind: "browser_act",
    request: { actions: [], loginApproval: { site: "a.test" } },
  };
  const both = { ...login, request: { ...login.request, purchaseApproval: { site: "a.test" } } };
  const refused = (by: string, answer: string, effect: { kind: string; request: unknown }) =>
    dozoOthersAllowRefused(run, by, answer, effect);

  it.each([
    ["a saved card", card, "payment"],
    ["a purchase", purchase, "payment"],
    ["a sign-in with a purchase", both, "payment"],
    ["a paid request", { kind: "paid_request", request: { url: "https://api.test" } }, "payment"],
    ["a wallet purchase", { kind: "request_purchase", request: {} }, "payment"],
    ["a page action it cannot read", { kind: "browser_act", request: null }, "action"],
  ])("lets only the run's member allow %s; anyone else only denies", (_, effect, why) => {
    // The card tells the owner why: only a payment is called one.
    expect(dozoMemberAllowsOnly(effect)).toBe(why);
    for (const other of ["ada", "bob"]) {
      expect(refused(other, "allow", effect)).toBe(true);
      expect(refused(other, "deny", effect)).toBe(false);
    }
    expect(refused("grace", "allow", effect)).toBe(false);
  });

  it.each([
    ["a sign-in", login],
    ["an email", { kind: "send_email", request: { to: "team@example.test" } }],
    ["a connector call", { kind: "mcp_call", request: ["catalog", "direct", {}] }],
  ])("keeps the owner's Allow once on %s", (_, effect) => {
    expect(refused("ada", "allow", effect)).toBe(false);
    expect(refused("ada", "always", effect)).toBe(true);
    expect(refused("bob", "always", effect)).toBe(true);
    expect(refused("ada", "deny", effect)).toBe(false);
    expect(refused("grace", "always", effect)).toBe(false);
    expect(dozoMemberAllowsOnly(effect)).toBe(false);
  });
});

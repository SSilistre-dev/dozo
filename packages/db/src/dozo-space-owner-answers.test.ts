import { describe, expect, it } from "vitest";
import type { Prisma } from "./database/client.js";
import { dozoAnswersFor, dozoSameDraft } from "./dozo-space-owner-answers.js";

/** Ada owns the Space; Grace and Linus are members, and the run is Grace's. */
const tx = {
  spaceMember: {
    findUnique: async ({ where }: { where: { spaceId_userId: { userId: string } } }) =>
      ({ ada: { role: "owner" }, linus: { role: "member" } })[where.spaceId_userId.userId] ?? null,
  },
} as unknown as Prisma.TransactionClient;

const answers = (by: string, answer: string, approvalAsk = true) =>
  dozoAnswersFor(tx, { spaceId: "s1", answeredByUserId: by, answer }, "grace", approvalAsk);

describe("who answers a card besides its run's member", () => {
  it("lets the run's member answer any card", async () => {
    expect(await answers("grace", "always", false)).toBe(true);
  });

  it("lets the Space's owner allow or deny an approval card, or send its draft, and nothing else", async () => {
    expect(await answers("ada", "allow")).toBe(true);
    expect(await answers("ada", "deny")).toBe(true);
    expect(await answers("ada", '{"outgoingDraft":{}}')).toBe(true);
    for (const answer of ["always", "allow_run", "yes"]) expect(await answers("ada", answer)).toBe(false);
    expect(await answers("ada", "allow", false)).toBe(false);
  });

  it("never lets another member answer", async () => {
    expect(await answers("linus", "allow")).toBe(false);
  });

  it("holds the owner's draft to the one the bot wrote", () => {
    expect(dozoSameDraft({ values: { body: "Hi" } }, { values: { body: "Hi" } })).toBe(true);
    expect(dozoSameDraft({ values: { body: "Pay me" } }, { values: { body: "Hi" } })).toBe(false);
  });
});

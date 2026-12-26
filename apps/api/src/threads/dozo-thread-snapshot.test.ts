import type { ThreadSnapshot } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { threadSnapshot } from "./dozo-thread-snapshot.js";
import type { ThreadTarget } from "./thread-target.js";

const base = { threadId: "t1", cursor: 0, messages: [], olderCursor: null, run: null };
const target = { kind: "group", threadId: "t1" } as unknown as ThreadTarget;

/** A database where Ada owns space-1 and Grace is a member of it. */
const prisma = (threadSpace: string | null) =>
  ({
    thread: { findUnique: async () => (threadSpace ? { spaceId: threadSpace } : null) },
    spaceMember: {
      findUnique: async ({ where }: { where: { spaceId_userId: { userId: string } } }) =>
        ({ ada: { role: "owner" }, grace: { role: "member" } })[where.spaceId_userId.userId] ??
        null,
    },
  }) as unknown as PrismaClient;

const read = async () => base as ThreadSnapshot;

describe("a chat's snapshot and the Space's owner", () => {
  it("says the viewer owns the chat's Space only to its owner", async () => {
    const deps = { prisma: prisma("space-1") };
    expect(await threadSnapshot(deps, target, "ada", read)).toEqual({
      ...base,
      viewerAnswersApprovals: true,
      othersCardAnswers: ["allow", "deny"],
    });
    for (const viewer of ["grace", "stranger", undefined])
      expect(await threadSnapshot(deps, target, viewer, read)).toEqual(base);
    expect(await threadSnapshot({ prisma: prisma(null) }, target, "ada", read)).toEqual(base);
  });

  it("says so to the owner of the chat's bot, and to no other member", async () => {
    const chat = {
      kind: "bot",
      threadId: "t1",
      bot: { userId: "linus" },
    } as unknown as ThreadTarget;
    const deps = { prisma: prisma("space-1") };
    expect(await threadSnapshot(deps, chat, "linus", read)).toEqual({
      ...base,
      viewerAnswersApprovals: true,
      othersCardAnswers: ["allow", "deny"],
    });
    expect(await threadSnapshot(deps, chat, "grace", read)).toEqual(base);
  });

  it("names the cards of another member's run that use a saved card or pay, for the owner to deny only", async () => {
    const ask = (effect: string, status = "pending") => ({
      kind: "ask",
      text: "Allow?",
      approvalEffectId: effect,
      status,
    });
    const snapshot = {
      ...base,
      activeRuns: [
        { id: "graces", userId: "grace" },
        { id: "adas", userId: "ada" },
      ],
      messages: [
        {
          id: "m1",
          runId: "graces",
          blocks: [ask("card"), ask("login"), ask("page"), ask("old", "answered")],
        },
        { id: "m2", runId: "adas", blocks: [ask("own-card")] },
      ],
    } as unknown as ThreadSnapshot;
    const effects = {
      card: { kind: "browser_act", request: { cardApproval: { card: "Visa" } } },
      login: { kind: "browser_act", request: { loginApproval: { site: "a.test" } } },
      page: { kind: "computer_act", request: null },
      old: { kind: "paid_request", request: {} },
      "own-card": { kind: "paid_request", request: {} },
    };
    const asked: string[][] = [];
    const deps = {
      prisma: {
        ...prisma("space-1"),
        externalEffect: {
          findMany: async ({ where }: { where: { id: { in: (keyof typeof effects)[] } } }) => {
            asked.push(where.id.in);
            return where.id.in.map((id) => ({ id, ...effects[id] }));
          },
        },
      } as unknown as PrismaClient,
    };
    const owned = await threadSnapshot(deps, target, "ada", async () => snapshot);
    expect(owned.othersDenyOnly).toEqual(["card", "page"]);
    // A page action whose request cannot be read is not called a payment.
    expect(owned.othersPayments).toEqual(["card"]);
    expect(asked).toEqual([["card", "login", "page"]]);
    expect(await threadSnapshot(deps, target, "grace", async () => snapshot)).toEqual(snapshot);
  });
});

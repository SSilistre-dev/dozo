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
    const chat = { kind: "bot", threadId: "t1", bot: { userId: "linus" } } as unknown as ThreadTarget;
    const deps = { prisma: prisma("space-1") };
    expect(await threadSnapshot(deps, chat, "linus", read)).toEqual({
      ...base,
      viewerAnswersApprovals: true,
      othersCardAnswers: ["allow", "deny"],
    });
    expect(await threadSnapshot(deps, chat, "grace", read)).toEqual(base);
  });
});

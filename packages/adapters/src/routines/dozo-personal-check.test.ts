import type { JobPublisher } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import { dozoPersonalCheckAllowed, dozoPersonalCheckCurrent } from "./dozo-personal-check.js";
import { reconcilePersonalCheckIns } from "./strategic-initiative.js";

const owner = "owner";
const bot = {
  id: "assistant",
  userId: owner,
  spaceId: "home",
  conversationMode: "private",
  primaryForUserId: owner,
  proactiveEnabled: true,
  archivedAt: null,
};
const chat = { memberBotId: bot.id, memberUserId: owner };

it("requires current consent and the owner's own member chat on every attempt", () => {
  expect(dozoPersonalCheckAllowed(bot, chat, owner)).toBe(true);
  for (const patch of [
    { conversationMode: "shared" },
    { conversationMode: "unknown" },
    { userId: "someone-else" },
    { primaryForUserId: null },
    { proactiveEnabled: false },
    { archivedAt: new Date(0) },
  ]) {
    expect(dozoPersonalCheckAllowed({ ...bot, ...patch }, chat, owner)).toBe(false);
  }
  for (const patch of [
    { memberBotId: null, memberUserId: null },
    { memberBotId: "other" },
    { memberUserId: "other" },
  ]) {
    expect(dozoPersonalCheckAllowed(bot, { ...chat, ...patch }, owner)).toBe(false);
  }
});

it("rechecks consent between connector calls in the same turn", async () => {
  const findUnique = vi.fn().mockResolvedValueOnce({ id: bot.id }).mockResolvedValueOnce(null);
  const prisma = { bot: { findUnique } } as unknown as PrismaClient;
  const allowed = () => dozoPersonalCheckCurrent(prisma, bot, "my-chat", owner);
  expect(await allowed()).toBe(true);
  expect(await allowed()).toBe(false);
});

async function sweep(mode: string, atLock: string) {
  const now = new Date("2026-11-01T12:00:00Z");
  const enqueue = vi.fn(async () => undefined);
  const thread = vi.fn(async () => ({ id: "my-chat", messages: [{ createdAt: now }] }));
  const source = vi.fn(async () => ({ id: "demo" }));
  const created: string[] = [];
  const tx = {
    $queryRaw: async () => [{ id: "my-chat" }],
    bot: {
      findFirst: async ({ where }: { where: { conversationMode?: string } }) =>
        !where.conversationMode || where.conversationMode === atLock ? { id: bot.id } : null,
    },
    run: {
      findMany: async () => [],
      findUnique: async () => null,
      create: async ({ data }: { data: { threadId: string } }) => {
        created.push(data.threadId);
        return { id: "check" };
      },
    },
  };
  const prisma = {
    bot: {
      // Return a stale shared row too, so an invalid candidate cannot read a connection.
      findMany: async ({ where }: { where: { id?: unknown } }) =>
        where.id ? [] : [{ ...bot, conversationMode: mode }],
    },
    space: { findFirst: async () => ({ id: bot.spaceId }) },
    thread: { findFirst: thread },
    connection: { findFirst: source },
    $transaction: async (work: (client: typeof tx) => unknown) => work(tx),
  } as unknown as PrismaClient;
  const jobs = { enqueue } as unknown as JobPublisher;
  await reconcilePersonalCheckIns({ prisma, jobs, now, pageSize: 10 });
  return { created, thread, source, enqueue };
}

it("skips solo shared bots before discovery and rechecks the mode under lock", async () => {
  const shared = await sweep("shared", "shared");
  expect(shared.thread).not.toHaveBeenCalled();
  expect(shared.source).not.toHaveBeenCalled();
  expect(shared.enqueue).not.toHaveBeenCalled();
  expect(shared.created).toEqual([]);
  const changed = await sweep("private", "shared");
  expect(changed.created).toEqual([]);
  expect(changed.enqueue).not.toHaveBeenCalled();
  const eligible = await sweep("private", "private");
  expect(eligible.thread).toHaveBeenCalledWith(
    expect.objectContaining({ where: { spaceId: bot.spaceId, ...chat } }),
  );
  expect(eligible.created).toEqual(["my-chat"]);
  expect(eligible.enqueue).toHaveBeenCalledOnce();
});

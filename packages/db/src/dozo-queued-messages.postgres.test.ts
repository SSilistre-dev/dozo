import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "./database/client.js";
import { createDb } from "./database/client.js";
import { asSystem } from "./database/row-security.js";
import {
  editQueuedMessage,
  enqueueMessage,
  listQueuedMessages,
  removeQueuedMessage,
  reorderQueuedMessages,
  sendQueuedMessageNow,
  startQueuedMessage,
} from "./dozo-queued-messages.js";
import { storedMessageBlocks } from "./threads/message-blocks.js";
import { createPendingSteeringRun } from "./threads/thread-steering.js";

// Runs against a migrated database only; the fork's unit gate has no database and skips it.

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

describePostgres("messages queued in a bot's chat (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const ids: string[] = [];

  beforeAll(() => {
    db = createDb(process.env.DATABASE_URL!);
    system = asSystem(db.prisma);
  });
  afterAll(async () => {
    if (!system) return;
    await system.organization.deleteMany({ where: { id: { in: ids } } });
    await system.user.deleteMany({ where: { id: { in: ids } } });
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  async function person(organizationId: string, id = randomUUID()) {
    if (id !== organizationId) ids.push(id);
    await system.user.create({
      data: { id, name: "Ada", email: `${id}@example.test`, emailVerified: true },
    });
    return id;
  }

  async function join(spaceId: string, userId: string) {
    const createdAt = new Date();
    await system.member.create({
      data: { id: `m-${userId}`, organizationId: spaceId, userId, role: "member", createdAt },
    });
    await system.spaceMember.create({
      data: { id: randomUUID(), spaceId, organizationId: spaceId, userId, createdAt },
    });
  }

  /** A Space whose owner is a member, with a bot, its chat, and the owner's turn under way. */
  async function chat() {
    const id = randomUUID();
    ids.push(id);
    await person(id, id);
    await system.organization.create({ data: { id, name: "P", slug: id, createdAt: new Date() } });
    await system.space.create({ data: { id, organizationId: id, name: "Home" } });
    await join(id, id);
    const bot = await system.bot.create({
      data: { spaceId: id, userId: id, name: "Chef", color: "test" },
    });
    const thread = await system.thread.create({ data: { spaceId: id, userId: id, botId: bot.id } });
    const task = await system.task.create({
      data: {
        spaceId: id,
        botId: bot.id,
        threadId: thread.id,
        userId: id,
        prompt: "Hi",
        status: "running",
      },
    });
    const run = await system.run.create({
      data: {
        spaceId: id,
        botId: bot.id,
        threadId: thread.id,
        taskId: task.id,
        userId: id,
        status: "running",
        trigger: "user",
      },
    });
    const at = { spaceId: id, threadId: thread.id, botId: bot.id };
    const queue = (text: string, userId = id) =>
      enqueueMessage(system, { ...at, userId, text }, async () => {});
    const start = () => startQueuedMessage(system, at, createPendingSteeringRun);
    /** The turn under way ends, as finalizing a run does, then starts what waits once committed. */
    const endTurn = async (status = "completed") => {
      await system.run.update({ where: { id: run.id }, data: { status } });
      await system.$transaction((tx) => createPendingSteeringRun(tx, at));
      return start();
    };
    const texts = (userId = id) =>
      listQueuedMessages(system, { ...at, userId }).then((rows) => rows.map((row) => row.text));
    return { id, at, runId: run.id, queue, start, endTurn, texts };
  }

  const userTexts = async (threadId: string) =>
    (
      await system.message.findMany({
        where: { threadId, role: "user" },
        orderBy: { seq: "asc" },
      })
    ).map((message) => storedMessageBlocks(message).find((block) => block.kind === "text")?.text);

  it("keeps queued messages out of the chat until the turn ends, then sends one per turn", async () => {
    const home = await chat();
    await home.queue("First");
    await home.queue("Second");
    expect(await home.start()).toEqual({ runId: null, seq: null, left: 2 });
    expect(await userTexts(home.at.threadId)).toEqual([]);
    expect(await system.steeringMessage.count({ where: { botId: home.at.botId } })).toBe(0);

    const next = await home.endTurn();
    expect(next).toMatchObject({ runId: expect.any(String), left: 1 });
    expect(await userTexts(home.at.threadId)).toEqual(["First"]);
    const steering = await system.steeringMessage.findMany({ where: { botId: home.at.botId } });
    expect(steering.map((row) => row.runId)).toEqual([next.runId]);
    expect(await home.texts()).toEqual(["Second"]);
  });

  it("starts nothing while the turn waits for an answer: it still holds the chat", async () => {
    const home = await chat();
    await home.queue("After the answer");
    expect(await home.endTurn("waiting_input")).toEqual({ runId: null, seq: null, left: 1 });
    expect(await userTexts(home.at.threadId)).toEqual([]);
  });

  it("edits, reorders and removes only the writer's own queued messages", async () => {
    const home = await chat();
    const a = await home.queue("A");
    const b = await home.queue("B");
    const own = { spaceId: home.id, userId: home.id };
    await editQueuedMessage(system, { ...own, id: a.id }, "A2");
    await reorderQueuedMessages(system, { ...home.at, userId: home.id }, [b.id, a.id]);
    expect(await home.texts()).toEqual(["B", "A2"]);
    await expect(
      reorderQueuedMessages(system, { ...home.at, userId: home.id }, [b.id, "gone"]),
    ).rejects.toThrow("The queue changed");
    await expect(
      removeQueuedMessage(system, { ...own, userId: "someone-else", id: b.id }),
    ).rejects.toThrow("no longer queued");
    await removeQueuedMessage(system, { ...own, id: b.id });
    expect(await home.texts()).toEqual(["A2"]);
  });

  it("sends a queued message now into the writer's own turn under way", async () => {
    const home = await chat();
    const queued = await home.queue("Now please");
    const sent = await sendQueuedMessageNow(
      system,
      { id: queued.id, spaceId: home.id, userId: home.id },
      createPendingSteeringRun,
    );
    expect(sent.runId).toBeNull();
    const steering = await system.steeringMessage.findMany({ where: { botId: home.at.botId } });
    expect(steering.map((row) => row.runId)).toEqual([home.runId]);
    expect(await userTexts(home.at.threadId)).toEqual(["Now please"]);
    expect(await home.texts()).toEqual([]);
  });

  it("sends at once when nothing is under way, and never for someone who left the Space", async () => {
    const home = await chat();
    const gone = await person(home.id);
    await home.queue("From someone who left", gone);
    expect(await home.endTurn()).toEqual({ runId: null, seq: null, left: 0 });
    await home.queue("Hello");
    expect(await home.start()).toMatchObject({ runId: expect.any(String), left: 0 });
    expect(await userTexts(home.at.threadId)).toEqual(["Hello"]);
  });
});

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "./database/client.js";
import { createDb } from "./database/client.js";
import { asSystem, runAsTenant } from "./database/row-security.js";
import type { ContentExportRecord } from "./history/content-export.js";
import { exportContent } from "./history/content-export.js";
import { lockRoutineItemScope } from "./runs/routine-items.js";

const describePostgres =
  process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL ? describe : describe.skip;

describePostgres("a bot's extra chats in the content export (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const organizations: string[] = [];

  beforeAll(() => {
    db = createDb(process.env.DATABASE_URL!);
    system = asSystem(db.prisma);
  });
  afterAll(async () => {
    if (!system) return;
    await system.organization.deleteMany({ where: { id: { in: organizations } } });
    await system.user.deleteMany({ where: { id: { in: organizations } } });
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  it("takes a bot's extra chat whole, as its main chat, not as another bot's chat", async () => {
    const id = randomUUID();
    organizations.push(id);
    const createdAt = new Date();
    await system.user.create({
      data: { id, name: "Ada", email: `${id}@example.test`, emailVerified: true },
    });
    await system.organization.create({ data: { id, name: "P", slug: id, createdAt } });
    await system.space.create({ data: { id, organizationId: id, name: "Home" } });
    const bot = await system.bot.create({
      data: { spaceId: id, userId: id, name: "Chef", color: "test" },
    });
    await system.thread.create({ data: { spaceId: id, userId: id, botId: bot.id } });
    const chatId = await system.$transaction(async (tx) => {
      const thread = await tx.thread.create({
        data: { spaceId: id, userId: id, historyCompactionSummary: "Garden talk." },
        select: { id: true },
      });
      await tx.$executeRaw`
        INSERT INTO dozo_bot_chats ("threadId", "botId", "spaceId", name)
        VALUES (${thread.id}, ${bot.id}, ${id}, 'Garden')`;
      return thread.id;
    });
    await system.message.create({
      data: { threadId: chatId, seq: 0, role: "user", blocks: [{ kind: "text", text: "Seeds?" }] },
    });
    await system.message.create({
      data: {
        threadId: chatId,
        seq: 1,
        role: "bot",
        botId: bot.id,
        blocks: [{ kind: "text", text: "Tomatoes." }],
      },
    });
    const records: ContentExportRecord[] = [];
    for await (const record of exportContent(system, { spaceId: id, botId: bot.id }))
      records.push(record);
    const texts = records.flatMap((record) =>
      record.type === "message" && record.threadId === chatId ? [record.text] : [],
    );
    expect(texts).toEqual(["Seeds?", "Tomatoes."]);
    expect(records).toContainEqual(
      expect.objectContaining({
        type: "thread",
        id: chatId,
        historyCompactionSummary: "Garden talk.",
      }),
    );
  });

  // Runs on the branded tree: the anchored rule in routine-items.ts reads the extra chat's bot.
  it("lets a routine that posts in an extra chat remember its items, and no other bot's routine", async () => {
    const id = randomUUID();
    organizations.push(id);
    await system.user.create({
      data: { id, name: "Ada", email: `${id}@example.test`, emailVerified: true },
    });
    await system.organization.create({ data: { id, name: "P", slug: id, createdAt: new Date() } });
    await system.space.create({ data: { id, organizationId: id, name: "Home" } });
    const [bot, other] = await Promise.all(
      ["Chef", "Scout"].map((name) =>
        system.bot.create({
          data: {
            spaceId: id,
            userId: id,
            name,
            color: "test",
            thread: { create: { spaceId: id, userId: id } },
          },
        }),
      ),
    );
    const chatId = await system.$transaction(async (tx) => {
      const thread = await tx.thread.create({
        data: { spaceId: id, userId: id },
        select: { id: true },
      });
      await tx.$executeRaw`
        INSERT INTO dozo_bot_chats ("threadId", "botId", "spaceId", name)
        VALUES (${thread.id}, ${bot!.id}, ${id}, 'Garden')`;
      return thread.id;
    });
    const routineRun = async (botId: string) => {
      const routine = await system.routine.create({
        data: {
          spaceId: id,
          userId: id,
          botId,
          name: "Digest",
          prompt: "Check the feed",
          crons: [],
          rememberItems: true,
        },
      });
      const task = await system.task.create({
        data: {
          spaceId: id,
          botId,
          threadId: chatId,
          userId: id,
          prompt: "Check the feed",
          status: "running",
        },
      });
      const run = await system.run.create({
        data: {
          spaceId: id,
          botId,
          threadId: chatId,
          userId: id,
          routineId: routine.id,
          taskId: task.id,
          trigger: "routine",
          status: "running",
        },
      });
      return { routineId: routine.id, runId: run.id };
    };
    const lock = (runId: string) =>
      runAsTenant({ spaceId: id, userId: id }, () =>
        db.prisma.$transaction((tx) => lockRoutineItemScope(tx, runId)),
      );

    const own = await routineRun(bot!.id);
    expect(await lock(own.runId)).toEqual({
      routineId: own.routineId,
      spaceId: id,
      userId: id,
      botId: bot!.id,
    });
    // The chat is Chef's: a run of another bot there is not in its own chat, as upstream has it.
    expect(await lock((await routineRun(other!.id)).runId)).toBeUndefined();
  });
});

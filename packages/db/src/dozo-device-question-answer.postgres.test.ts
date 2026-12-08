import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "./database/client.js";
import { createDb } from "./database/client.js";
import { asSystem, runAsTenant } from "./database/row-security.js";
import { createThreadMessage } from "./threads/messages.js";
import { answerRunInput } from "./threads/thread-ask.js";

// The card an agent's permission question on the person's own computer becomes
// (packages/adapters/src/cli-models/dozo-device-agent-turn.ts): its answer reaches that computer,
// so only the run's member, the computer's owner, may give it. Runs on the branded tree only,
// against a migrated database; the fork's unit gate has no database and skips it.

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

describePostgres("a question from an agent on the person's computer (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  const users: string[] = [];

  async function user(name: string) {
    const id = `device-question-${randomUUID()}`;
    users.push(id);
    await system.user.create({
      data: { id, name, email: `${id}@example.test`, emailVerified: true },
    });
    return id;
  }

  /** A shared Space whose owner is someone else, and a member's run waiting on the question. */
  async function questionCard() {
    const ownerId = await user("Ada");
    const createdAt = new Date();
    await system.organization.create({
      data: { id: ownerId, name: "Team", slug: ownerId, createdAt },
    });
    const spaceId = randomUUID();
    const join = async (userId: string, role: string) => {
      await system.member.create({
        data: { id: `m-${userId}`, organizationId: ownerId, userId, role, createdAt },
      });
      await system.spaceMember.create({
        data: { id: randomUUID(), spaceId, organizationId: ownerId, userId, role, createdAt },
      });
    };
    await system.member.create({
      data: { id: `m-${ownerId}`, organizationId: ownerId, userId: ownerId, role: "owner", createdAt },
    });
    await system.space.create({
      data: { id: spaceId, organizationId: ownerId, name: "Team", createdByUserId: ownerId },
    });
    await system.spaceMember.create({
      data: {
        id: randomUUID(),
        spaceId,
        organizationId: ownerId,
        userId: ownerId,
        role: "owner",
        createdAt,
      },
    });
    const userId = await user("Grace");
    await join(userId, "member");
    const otherId = await user("Linus");
    await join(otherId, "member");
    const bot = await system.bot.create({
      data: { spaceId, userId, name: "Coder", color: "slate" },
    });
    const thread = await system.thread.create({ data: { spaceId, userId, botId: bot.id } });
    const task = await system.task.create({
      data: {
        spaceId,
        userId,
        botId: bot.id,
        threadId: thread.id,
        prompt: "Fix the tests",
        status: "waiting_input",
      },
    });
    const run = await system.run.create({
      data: {
        spaceId,
        userId,
        botId: bot.id,
        threadId: thread.id,
        taskId: task.id,
        status: "waiting_input",
        trigger: "user",
      },
    });
    await system.attempt.create({ data: { runId: run.id, fence: 1, status: "waiting_input" } });
    const message = await createThreadMessage(system, {
      threadId: thread.id,
      botId: bot.id,
      runId: run.id,
      role: "bot",
      blocks: [
        {
          kind: "ask",
          text: "Antigravity asks before it goes on (execute).",
          detail: "Run the tests",
          detailFormat: "text",
          status: "pending",
          actions: [
            { id: "allow-once", label: "Allow once" },
            { id: "decline", label: "Decline" },
          ],
        },
      ],
    });
    const answer = (by: string) =>
      runAsTenant({ userId: by, spaceId }, () =>
        answerRunInput(prisma, {
          spaceId,
          threadId: thread.id,
          runId: run.id,
          messageId: message.id,
          answeredByUserId: by,
          answer: "Allow once",
        }),
      );
    return { ownerId, userId, otherId, answer };
  }

  beforeAll(() => {
    const db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
    system = asSystem(prisma);
    close = () => db.pool.end();
  });

  afterAll(async () => {
    await system.organization.deleteMany({ where: { id: { in: users } } });
    await system.user.deleteMany({ where: { id: { in: users } } });
    await close();
  });

  it("takes only the answer of the run's member, never another member's or the Space owner's", async () => {
    const card = await questionCard();
    expect(await card.answer(card.otherId)).toBeFalsy();
    expect(await card.answer(card.ownerId)).toBeFalsy();
    expect(await card.answer(card.userId)).toBeTruthy();
  });
});

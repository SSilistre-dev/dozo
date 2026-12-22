import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "./database/client.js";
import { createDb } from "./database/client.js";
import { asSystem, runAsTenant } from "./database/row-security.js";
import { dozoWaitingApprovals } from "./dozo-waiting-approvals.js";
import { createThreadMessage } from "./threads/messages.js";
import { answerRunInput } from "./threads/thread-ask.js";

// The approval cards waiting for a person (dozo-waiting-approvals.ts). Runs on the branded tree
// only, against a migrated database; the fork's unit gate has no database and skips it.

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

describePostgres("the approval cards waiting for a person (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  const users: string[] = [];

  /** Ada owns the Space; Grace runs Bob's bot there, waiting on an email's approval card. */
  async function approvalCard() {
    const createdAt = new Date();
    const person = async (name: string, role: "owner" | "member") => {
      const id = `waiting-approvals-${randomUUID()}`;
      users.push(id);
      await system.user.create({
        data: { id, name, email: `${id}@example.test`, emailVerified: true },
      });
      return { id, role };
    };
    const [ada, grace, bob, linus] = [
      await person("Ada", "owner"),
      await person("Grace", "member"),
      await person("Bob", "member"),
      await person("Linus", "member"),
    ];
    const organizationId = ada.id;
    await system.organization.create({
      data: { id: organizationId, name: "Team", slug: organizationId, createdAt },
    });
    const spaceId = randomUUID();
    await system.space.create({
      data: { id: spaceId, organizationId, name: "Home", createdByUserId: ada.id },
    });
    for (const { id, role } of [ada, grace, bob, linus]) {
      await system.member.create({
        data: { id: `m-${id}`, organizationId, userId: id, role, createdAt },
      });
      await system.spaceMember.create({
        data: { id: randomUUID(), spaceId, organizationId, userId: id, role, createdAt },
      });
    }
    const bot = await system.bot.create({
      data: { spaceId, userId: bob.id, name: "Chef", color: "slate" },
    });
    const thread = await system.thread.create({
      data: { spaceId, userId: grace.id, botId: bot.id },
    });
    const task = await system.task.create({
      data: {
        spaceId,
        userId: grace.id,
        botId: bot.id,
        threadId: thread.id,
        prompt: "Send the menu",
        status: "waiting_input",
      },
    });
    const run = await system.run.create({
      data: {
        spaceId,
        userId: grace.id,
        botId: bot.id,
        threadId: thread.id,
        taskId: task.id,
        status: "waiting_input",
        trigger: "user",
      },
    });
    await system.attempt.create({ data: { runId: run.id, fence: 1, status: "waiting_input" } });
    const effect = await system.externalEffect.create({
      data: {
        spaceId,
        runId: run.id,
        kind: "send_email",
        idempotencyKey: randomUUID(),
        status: "intended",
        request: { to: "team@example.test", subject: "Menu", body: "Soup today" },
      },
    });
    const message = await createThreadMessage(system, {
      threadId: thread.id,
      botId: bot.id,
      runId: run.id,
      role: "bot",
      blocks: [
        {
          kind: "ask",
          approvalEffectId: effect.id,
          text: "Review before send_email",
          status: "pending",
          actions: [
            { id: "allow", label: "Allow once" },
            { id: "deny", label: "Deny" },
          ],
        },
      ],
    });
    const waitingFor = (userId: string) => dozoWaitingApprovals(prisma, { userId, spaceId });
    const answer = () =>
      runAsTenant({ userId: grace.id, spaceId }, () =>
        answerRunInput(prisma, {
          spaceId,
          threadId: thread.id,
          runId: run.id,
          messageId: message.id,
          answeredByUserId: grace.id,
          answer: "allow",
        }),
      );
    return { spaceId, bot, thread, run, ada, grace, bob, linus, waitingFor, answer };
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

  it("lists a pending card to its run's member", async () => {
    const card = await approvalCard();
    const waiting = await card.waitingFor(card.grace.id);
    expect(waiting.count).toBe(1);
    expect(waiting.items).toEqual([
      {
        spaceId: card.spaceId,
        botId: card.bot.id,
        groupId: null,
        threadId: card.thread.id,
        chatId: null,
        runId: card.run.id,
        botName: "Chef",
        title: "Review before send_email",
        createdAt: expect.any(String),
      },
    ]);
  });

  it("lists another member's card to the Space's owner and the bot's owner only", async () => {
    const card = await approvalCard();
    expect((await card.waitingFor(card.ada.id)).count).toBe(1);
    expect((await card.waitingFor(card.bob.id)).count).toBe(1);
    expect(await card.waitingFor(card.linus.id)).toEqual({ count: 0, items: [] });
  });

  it("leaves a card out while its run's member no longer sees the bot", async () => {
    const card = await approvalCard();
    await system.bot.update({ where: { id: card.bot.id }, data: { access: "selected" } });
    expect((await card.waitingFor(card.grace.id)).count).toBe(0);
    expect((await card.waitingFor(card.ada.id)).count).toBe(1);
    expect((await card.waitingFor(card.bob.id)).count).toBe(1);
    await system.botMember.create({
      data: { botId: card.bot.id, spaceId: card.spaceId, userId: card.grace.id, role: "user" },
    });
    expect((await card.waitingFor(card.grace.id)).count).toBe(1);
  });

  it("drops a card once it is answered", async () => {
    const card = await approvalCard();
    expect(await card.answer()).toBe(true);
    for (const person of [card.grace, card.ada, card.bob])
      expect((await card.waitingFor(person.id)).count).toBe(0);
  });
});

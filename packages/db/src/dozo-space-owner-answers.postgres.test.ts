import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "./database/client.js";
import { createDb } from "./database/client.js";
import { asSystem, runAsTenant } from "./database/row-security.js";
import { createThreadMessage } from "./threads/messages.js";
import { answerRunInput } from "./threads/thread-ask.js";

// A Space's owner, or the run bot's owner, answers another member's approval card
// (dozo-space-owner-answers.ts and the rules on packages/db/src/threads/thread-ask.ts). Runs on the
// branded tree only, against a migrated database; the fork's unit gate has no database and skips it.

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

describePostgres("the Space owner's answer (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  const users: string[] = [];

  async function user(name: string) {
    const id = `owner-answers-${randomUUID()}`;
    users.push(id);
    await system.user.create({
      data: { id, name, email: `${id}@example.test`, emailVerified: true },
    });
    return id;
  }

  /**
   * Grace's run of Bob's bot, in Ada's Space, waiting on the approval card of an email. With
   * `recipients`, the run is Bob's own and the card asks about them, as the gate asks only then.
   */
  async function approvalCard(recipients?: string[]) {
    const userId = await user("Ada");
    const createdAt = new Date();
    await system.organization.create({
      data: { id: userId, name: "Team", slug: userId, createdAt },
    });
    await system.member.create({
      data: { id: `m-${userId}`, organizationId: userId, userId, role: "owner", createdAt },
    });
    const spaceId = randomUUID();
    await system.space.create({
      data: { id: spaceId, organizationId: userId, name: "Home", createdByUserId: userId },
    });
    await system.spaceMember.create({
      data: { id: randomUUID(), spaceId, organizationId: userId, userId, role: "owner", createdAt },
    });
    const otherId = await user("Grace");
    await system.member.create({
      data: {
        id: `m-${otherId}`,
        organizationId: userId,
        userId: otherId,
        role: "member",
        createdAt,
      },
    });
    await system.spaceMember.create({
      data: {
        id: randomUUID(),
        spaceId,
        organizationId: userId,
        userId: otherId,
        role: "member",
        createdAt,
      },
    });
    const linusId = await user("Linus");
    const botOwnerId = await user("Bob");
    for (const member of [linusId, botOwnerId]) {
      await system.member.create({
        data: {
          id: `m-${member}`,
          organizationId: userId,
          userId: member,
          role: "member",
          createdAt,
        },
      });
      await system.spaceMember.create({
        data: {
          id: randomUUID(),
          spaceId,
          organizationId: userId,
          userId: member,
          role: "member",
          createdAt,
        },
      });
    }
    // From here on the run and its chat are Grace's, on Bob's bot.
    const ownerId = userId;
    const runUserId = recipients ? botOwnerId : otherId;
    if (recipients)
      await system.user.update({
        where: { id: botOwnerId },
        data: { botEmailOwnerApprovals: true },
      });
    const bot = await system.bot.create({
      data: { spaceId, userId: botOwnerId, name: "Chef", color: "slate" },
    });
    await system.botEmailAddress.create({ data: { name: `chef-${bot.id}`, botId: bot.id } });
    const thread = await system.thread.create({
      data: { spaceId, userId: runUserId, botId: bot.id },
    });
    const task = await system.task.create({
      data: {
        spaceId,
        userId: runUserId,
        botId: bot.id,
        threadId: thread.id,
        prompt: "Fill in the form",
        status: "waiting_input",
      },
    });
    const run = await system.run.create({
      data: {
        spaceId,
        userId: runUserId,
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
          ...(recipients ? { emailRecipients: recipients } : {}),
          actions: [
            { id: "allow", label: "Allow once" },
            { id: "always", label: "Always allow this tool" },
            { id: "deny", label: "Deny" },
          ],
        },
      ],
    });
    const answer = (by: string, choice = "allow") =>
      runAsTenant({ userId: by, spaceId }, () =>
        answerRunInput(prisma, {
          spaceId,
          threadId: thread.id,
          runId: run.id,
          messageId: message.id,
          answeredByUserId: by,
          answer: choice,
        }),
      );
    const effectStatus = async () =>
      (await system.externalEffect.findUniqueOrThrow({ where: { id: effect.id } })).status;
    const rules = async () =>
      (await system.actionApprovalRule.count({ where: { spaceId } })) +
      (await system.userActionApprovalRule.count({ where: { userId: runUserId } })) +
      (await system.userActionApprovalRule.count({ where: { userId: ownerId } })) +
      (await system.userActionApprovalRule.count({ where: { userId: botOwnerId } }));
    const allowedRecipients = async () =>
      (await system.botEmailAddress.findUniqueOrThrow({ where: { botId: bot.id } }))
        .allowedRecipients;
    return {
      ownerId,
      runUserId,
      linusId,
      botOwnerId,
      answer,
      effectStatus,
      rules,
      allowedRecipients,
    };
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

  it("takes the Space owner's Allow once on another member's approval card", async () => {
    const card = await approvalCard();
    expect(await card.answer(card.ownerId)).toBe(true);
    expect(await card.effectStatus()).toBe("approved");
    expect(await card.rules()).toBe(0);
  });

  it("takes the Space owner's Deny", async () => {
    const card = await approvalCard();
    expect(await card.answer(card.ownerId, "deny")).toBe(true);
    expect(await card.effectStatus()).toBe("denied");
  });

  it("refuses the owner's Always allow, and another member's answer, and keeps the card for its run's member", async () => {
    const card = await approvalCard();
    expect(await card.answer(card.ownerId, "always")).toBeFalsy();
    expect(await card.answer(card.linusId)).toBeFalsy();
    expect(await card.effectStatus()).toBe("intended");
    expect(await card.rules()).toBe(0);
    expect(await card.answer(card.runUserId)).toBe(true);
  });

  it("lets only the run's member approve an email's recipients for good", async () => {
    const card = await approvalCard(["new@example.test"]);
    expect(await card.answer(card.ownerId, "always")).toBeFalsy();
    expect(await card.answer(card.linusId, "always")).toBeFalsy();
    expect(await card.allowedRecipients()).toEqual([]);
    expect(await card.effectStatus()).toBe("intended");
    expect(await card.answer(card.runUserId, "always")).toBe(true);
    expect(await card.allowedRecipients()).toEqual(["new@example.test"]);
    // The tool itself is not allowed by it.
    expect(await card.rules()).toBe(0);
  });

  it("approves no recipient for good while the organization allows no permanent approvals", async () => {
    const card = await approvalCard(["new@example.test"]);
    await system.organization.update({
      where: { id: card.ownerId },
      data: { allowPermanentApprovals: false },
    });
    await expect(card.answer(card.runUserId, "always")).rejects.toThrow();
    expect(await card.allowedRecipients()).toEqual([]);
    expect(await card.effectStatus()).toBe("intended");
    // Allow once still sends this email, and saves nobody.
    expect(await card.answer(card.runUserId)).toBe(true);
    expect(await card.allowedRecipients()).toEqual([]);
  });

  it("takes the bot owner's Allow once, refuses their Always allow, and keeps only the first answer", async () => {
    const card = await approvalCard();
    expect(await card.answer(card.botOwnerId, "always")).toBeFalsy();
    expect(await card.answer(card.botOwnerId)).toBe(true);
    expect(await card.answer(card.runUserId, "deny")).toBeFalsy();
    expect(await card.effectStatus()).toBe("approved");
    expect(await card.rules()).toBe(0);
  });
});

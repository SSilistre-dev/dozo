import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "./database/client.js";
import { createDb } from "./database/client.js";
import { asSystem, runAsTenant } from "./database/row-security.js";
import { clearDozoChatAllows, listDozoChatAllows } from "./dozo-chat-allows.js";
import { createThreadMessage } from "./threads/messages.js";
import { answerRunInput } from "./threads/thread-ask.js";

// Allow in this chat on an approval card (dozo/brand/brand.json, packages/db/src/threads/thread-ask.ts;
// the gate is packages/adapters/src/dozo-chat-allow.ts). Runs on the branded tree only, against a
// migrated database; the fork's unit gate has no database and skips it.

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

const ACTIONS = [
  { id: "allow", label: "Allow once" },
  { id: "allow_chat", label: "Allow in this chat" },
  { id: "always", label: "Always allow this tool" },
  { id: "deny", label: "Deny" },
];

describePostgres("Allow in this chat (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  const users: string[] = [];

  async function user(name: string) {
    const id = `chat-allow-${randomUUID()}`;
    users.push(id);
    await system.user.create({
      data: { id, name, email: `${id}@example.test`, emailVerified: true },
    });
    return id;
  }

  /**
   * A Space whose owner (Ada) owns a bot, and Grace, a member, whose run in the bot's chat waits on
   * a card for `kind`. The card offers Allow in this chat.
   */
  async function card(kind = "send_email", request: object = { to: "ada@example.test" }) {
    const ownerId = await user("Ada");
    const createdAt = new Date();
    await system.organization.create({
      data: { id: ownerId, name: "Team", slug: ownerId, createdAt },
    });
    const memberId = await user("Grace");
    const spaceId = randomUUID();
    for (const [userId, role] of [
      [ownerId, "owner"],
      [memberId, "member"],
    ] as const) {
      await system.member.create({
        data: { id: `m-${userId}`, organizationId: ownerId, userId, role, createdAt },
      });
    }
    await system.space.create({
      data: { id: spaceId, organizationId: ownerId, name: "Home", createdByUserId: ownerId },
    });
    for (const [userId, role] of [
      [ownerId, "owner"],
      [memberId, "member"],
    ] as const) {
      await system.spaceMember.create({
        data: { id: randomUUID(), spaceId, organizationId: ownerId, userId, role, createdAt },
      });
    }
    const bot = await system.bot.create({
      data: { spaceId, userId: ownerId, name: "Chef", color: "slate" },
    });
    const thread = await system.thread.create({
      data: { spaceId, userId: ownerId, botId: bot.id },
    });
    const task = await system.task.create({
      data: {
        spaceId,
        userId: memberId,
        botId: bot.id,
        threadId: thread.id,
        prompt: "Tidy the inbox",
        status: "waiting_input",
      },
    });
    const run = await system.run.create({
      data: {
        spaceId,
        userId: memberId,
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
        kind,
        idempotencyKey: randomUUID(),
        status: "intended",
        request,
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
          text: `Review before ${kind}`,
          status: "pending",
          actions: ACTIONS,
        },
      ],
    });
    const answer = (by: string, answer = "allow_chat") =>
      runAsTenant({ userId: by, spaceId }, () =>
        answerRunInput(prisma, {
          spaceId,
          threadId: thread.id,
          runId: run.id,
          messageId: message.id,
          answeredByUserId: by,
          answer,
        }),
      );
    const effectStatus = async () =>
      (await system.externalEffect.findUniqueOrThrow({ where: { id: effect.id } })).status;
    const rules = async () =>
      (await system.actionApprovalRule.count({ where: { spaceId } })) +
      (await system.userActionApprovalRule.count({
        where: { userId: { in: [ownerId, memberId] } },
      }));
    const allows = (userId: string, threadId = thread.id) =>
      runAsTenant({ userId, spaceId }, () => listDozoChatAllows(prisma, { threadId, userId }));
    return { ownerId, memberId, spaceId, threadId: thread.id, answer, effectStatus, rules, allows };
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

  it("allows the call, keeps the tool for the member in this chat only, and saves no rule", async () => {
    const chat = await card();
    expect(await chat.answer(chat.memberId)).toBe(true);
    expect(await chat.effectStatus()).toBe("approved");
    expect(await chat.rules()).toBe(0);
    expect(await chat.allows(chat.memberId)).toEqual([
      { matchKind: "tool", matchValue: "send_email" },
    ]);
    // Not another chat, and not anyone else in this one.
    expect(await chat.allows(chat.memberId, randomUUID())).toEqual([]);
    expect(await chat.allows(chat.ownerId)).toEqual([]);
  });

  it("keeps the site of a fetch, as Always allow would", async () => {
    const chat = await card("web_fetch", { url: "https://example.com/prices" });
    expect(await chat.answer(chat.memberId)).toBe(true);
    expect(await chat.allows(chat.memberId)).toEqual([
      { matchKind: "site", matchValue: "example.com" },
    ]);
  });

  it("refuses the Space's and the bot's owner, who may only allow once or deny", async () => {
    const chat = await card();
    expect(await chat.answer(chat.ownerId)).toBeFalsy();
    expect(await chat.effectStatus()).toBe("intended");
    expect(await chat.allows(chat.memberId)).toEqual([]);
    expect(await chat.allows(chat.ownerId)).toEqual([]);
    expect(await chat.answer(chat.ownerId, "allow")).toBe(true);
    expect(await chat.allows(chat.memberId)).toEqual([]);
  });

  it("refuses it on a command, whose Always allow saves a command rule instead", async () => {
    const chat = await card("shell", { command: "npm install" });
    expect(await chat.answer(chat.memberId)).toBeFalsy();
    expect(await chat.effectStatus()).toBe("intended");
  });

  it("refuses a lasting answer while the organization has permanent approvals off", async () => {
    const setAllowed = (id: string, allowPermanentApprovals: boolean) =>
      system.organization.update({ where: { id }, data: { allowPermanentApprovals } });
    const chat = await card();
    const command = await card("shell", { command: "npm install" });
    await setAllowed(chat.ownerId, false);
    await setAllowed(command.ownerId, false);
    await expect(chat.answer(chat.memberId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(command.answer(command.memberId, "always")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await chat.effectStatus()).toBe("intended");
    expect(await command.effectStatus()).toBe("intended");
    // Turning it back on revives nothing, and the card still takes a one-time answer.
    await setAllowed(chat.ownerId, true);
    expect(await chat.allows(chat.memberId)).toEqual([]);
    expect(await chat.answer(chat.memberId, "allow")).toBe(true);
    const [saved] = await system.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM dozo_command_policies
      WHERE "spaceId" = ${command.spaceId}`;
    expect(saved?.count).toBe(0);
  });

  it("ends with the chat: archiving clears it, deleting the chat takes it", async () => {
    const archived = await card();
    expect(await archived.answer(archived.memberId)).toBe(true);
    await runAsTenant({ userId: archived.ownerId, spaceId: archived.spaceId }, () =>
      clearDozoChatAllows(prisma, archived.threadId),
    );
    expect(await archived.allows(archived.memberId)).toEqual([]);
    const deleted = await card();
    expect(await deleted.answer(deleted.memberId)).toBe(true);
    await system.thread.delete({ where: { id: deleted.threadId } });
    const [left] = await system.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM dozo_chat_allows WHERE "threadId" = ${deleted.threadId}`;
    expect(left?.count).toBe(0);
  });
});

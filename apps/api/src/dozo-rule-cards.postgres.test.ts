import { randomUUID } from "node:crypto";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { runContinueJob } from "@rakazo/adapter-kit";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createThreadEvents,
  createThreadMessageInTransaction,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { dozoApproveRuleCards } from "./dozo-rule-cards.js";
import type { RouterDeps } from "./router.js";
import { createRouter } from "./router.js";
import { handleRpcError } from "./rpc-errors.js";

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

/**
 * An always-allow rule the member saves, in Settings > Rules or with Always allow on a card,
 * approves their other cards waiting in that Space that offer Always allow for what it allows.
 */
describePostgres("a saved rule approves the cards it passes (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let handler: RPCHandler<Record<string, unknown>>;
  let deps: RouterDeps;
  const enqueue = vi.fn();
  const users: string[] = [];

  async function person(): Promise<Actor> {
    const id = `rule-cards-${randomUUID()}`;
    users.push(id);
    const createdAt = new Date();
    await system.user.create({
      data: { id, name: "Ada", email: `${id}@example.test`, emailVerified: true },
    });
    await system.organization.create({ data: { id, name: "Personal", slug: id, createdAt } });
    await system.member.create({
      data: { id: `m-${id}`, organizationId: id, userId: id, role: "owner", createdAt },
    });
    return { userId: id, spaceId: await space(id, id), email: `${id}@example.test`, isDeploymentOwner: false };
  }

  async function space(organizationId: string, userId: string) {
    const spaceId = randomUUID();
    await system.space.create({
      data: { id: spaceId, organizationId, name: "Home", createdByUserId: userId },
    });
    await join(spaceId, organizationId, userId, "owner");
    return spaceId;
  }

  async function join(spaceId: string, organizationId: string, userId: string, role: string) {
    await system.spaceMember.create({
      data: { id: randomUUID(), spaceId, organizationId, userId, role, createdAt: new Date() },
    });
  }

  /** A run of `userId` in the Space, waiting on an approval card for one call of `kind`. */
  async function card(
    at: { spaceId: string; ownerId: string },
    userId: string,
    kind: string,
    offersAlways = true,
  ) {
    const bot = await system.bot.create({
      data: { spaceId: at.spaceId, userId: at.ownerId, name: "Chef", color: "slate" },
    });
    const thread = await system.thread.create({
      data: { spaceId: at.spaceId, userId, botId: bot.id },
    });
    const task = await system.task.create({
      data: {
        spaceId: at.spaceId,
        userId,
        botId: bot.id,
        threadId: thread.id,
        prompt: "Send the report",
        status: "waiting_input",
      },
    });
    const run = await system.run.create({
      data: {
        spaceId: at.spaceId,
        userId,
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
        spaceId: at.spaceId,
        runId: run.id,
        kind,
        idempotencyKey: randomUUID(),
        status: "intended",
        request: { to: "team@example.test" },
      },
    });
    const message = await system.$transaction((tx) =>
      createThreadMessageInTransaction(tx, {
        threadId: thread.id,
        botId: bot.id,
        runId: run.id,
        role: "bot",
        blocks: [
          {
            kind: "ask",
            approvalEffectId: effect.id,
            text: `Allow ${kind}?`,
            status: "pending",
            actions: [
              { id: "allow", label: "Allow once" },
              ...(offersAlways ? [{ id: "always", label: "Always allow this tool" }] : []),
              { id: "deny", label: "Deny" },
            ],
          },
        ],
      }),
    );
    return { botId: bot.id, runId: run.id, effectId: effect.id, messageId: message.id };
  }

  const status = async (made: { effectId: string }) =>
    (await system.externalEffect.findUniqueOrThrow({ where: { id: made.effectId } })).status;
  const woken = (made: { runId: string }) =>
    enqueue.mock.calls.filter(
      ([job]) =>
        job.name === "run.continue" && job.replaceKey === runContinueJob(made.runId).replaceKey,
    ).length;

  async function call(actor: Actor, path: string, input: unknown) {
    const { response } = await handler.handle(
      new Request(`http://127.0.0.1/rpc/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ json: input }),
      }),
      { prefix: "/rpc", context: { actor } },
    );
    return response!.status;
  }

  const alwaysAllow = (actor: Actor, tool: string) =>
    call(actor, "approvalRules/set", {
      effect: "always_allow",
      matchKind: "tool",
      matchValue: tool,
    });

  beforeAll(() => {
    db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
    system = asSystem(prisma);
    deps = {
      prisma,
      env: {
        agentRuntime: "scripted",
        defaultProvider: "fake",
        defaultModel: "fake-model",
        webOrigin: "https://app.example.test",
        screenProxySecret: "fake-test-secret",
        sandboxProvider: "fake",
      },
      events: createThreadEvents(prisma),
      jobs: { enqueue, cancel: vi.fn().mockResolvedValue(undefined) },
      memoryProviders: { resolve: async () => null },
      secrets: { remove: vi.fn().mockResolvedValue(undefined) },
      dataDir: "/tmp/dozo-rule-cards-test",
    } as unknown as RouterDeps;
    handler = new RPCHandler(createRouter(deps), {
      clientInterceptors: [
        onError((error, { path, signal }) => handleRpcError(error, path, signal)),
      ],
    });
  });

  beforeEach(() => enqueue.mockClear());

  afterAll(async () => {
    if (!prisma) return;
    await system.organization.deleteMany({ where: { id: { in: users } } });
    await system.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
    await db.pool.end();
  });

  it("approves, from Settings, the member's waiting card for that tool in the Space only", async () => {
    const owner = await person();
    const other = await person();
    await system.member.create({
      data: {
        id: `m-${other.userId}-joined`,
        organizationId: owner.userId,
        userId: other.userId,
        role: "member",
        createdAt: new Date(),
      },
    });
    await join(owner.spaceId, owner.userId, other.userId, "member");
    const here = { spaceId: owner.spaceId, ownerId: owner.userId };
    const elsewhere = { spaceId: await space(owner.userId, owner.userId), ownerId: owner.userId };

    const covered = await card(here, owner.userId, "gmail_send");
    const otherTool = await card(here, owner.userId, "slack_post");
    const onceOnly = await card(here, owner.userId, "gmail_send", false);
    const othersCard = await card(here, other.userId, "gmail_send");
    const otherSpace = await card(elsewhere, owner.userId, "gmail_send");

    expect(await alwaysAllow(owner, "gmail_send")).toBe(200);

    expect(await status(covered)).toBe("approved");
    expect(woken(covered)).toBe(1);
    const run = await system.run.findUniqueOrThrow({ where: { id: covered.runId } });
    expect(run.status).toBe("queued");
    const message = await system.message.findUniqueOrThrow({ where: { id: covered.messageId } });
    expect(message.blocks).toMatchObject([{ status: "answered", answer: "allow" }]);
    for (const kept of [otherTool, onceOnly, othersCard, otherSpace]) {
      expect(await status(kept)).toBe("intended");
      expect(woken(kept)).toBe(0);
    }
  });

  it("approves nothing for a rule that does not allow", async () => {
    const owner = await person();
    const waiting = await card({ spaceId: owner.spaceId, ownerId: owner.userId }, owner.userId, "gmail_send");
    expect(
      await call(owner, "approvalRules/set", {
        effect: "require_approval",
        matchKind: "tool",
        matchValue: "gmail_send",
      }),
    ).toBe(200);
    expect(await status(waiting)).toBe("intended");
  });

  it("saves the rule from Always allow on a card and approves the member's other card it passes", async () => {
    const owner = await person();
    const here = { spaceId: owner.spaceId, ownerId: owner.userId };
    const answered = await card(here, owner.userId, "gmail_send");
    const sibling = await card(here, owner.userId, "gmail_send");

    expect(
      await call(owner, "threads/answer", {
        botId: answered.botId,
        runId: answered.runId,
        messageId: answered.messageId,
        answer: "always",
      }),
    ).toBe(200);

    expect(
      await system.userActionApprovalRule.findMany({
        where: { userId: owner.userId },
        select: { effect: true, matchKind: true, matchValue: true },
      }),
    ).toEqual([{ effect: "always_allow", matchKind: "tool", matchValue: "gmail_send" }]);
    expect(await status(answered)).toBe("approved");
    expect(await status(sibling)).toBe("approved");
    expect(woken(sibling)).toBe(1);
  });

  it("approves each card once when saves race", async () => {
    const owner = await person();
    const waiting = await card({ spaceId: owner.spaceId, ownerId: owner.userId }, owner.userId, "gmail_send");
    await system.userActionApprovalRule.create({
      data: {
        userId: owner.userId,
        effect: "always_allow",
        matchKind: "tool",
        matchValue: "gmail_send",
      },
    });
    const approve = () => runAsTenant(owner, () => dozoApproveRuleCards(deps, owner));
    await Promise.all([approve(), approve()]);
    await approve();
    expect(await status(waiting)).toBe("approved");
    expect(woken(waiting)).toBe(1);
  });
});

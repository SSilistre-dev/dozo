import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, createDb, createThreadEvents } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "./router.js";
import { createRouter } from "./router.js";
import { handleRpcError } from "./rpc-errors.js";

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

/** A group leader's routing, through the app's own send route. */
describePostgres("group leader routing (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let handler: RPCHandler<Record<string, unknown>>;
  let dataDir: string;
  const organizations: string[] = [];

  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
    system = asSystem(prisma);
    dataDir = await mkdtemp(join(process.cwd(), ".dozo-group-leader-routing-"));
    await system.deploymentSettings.upsert({
      where: { id: "default" },
      create: { id: "default", defaultModelProvider: "openrouter", defaultModelId: "fake" },
      update: {},
    });
    const deps = {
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
      jobs: {
        enqueue: vi.fn(),
        enqueueIn: async () => undefined,
        enqueueManyIn: async () => undefined,
        cancelIn: async () => undefined,
        cancel: vi.fn().mockResolvedValue(undefined),
      },
      secrets: { remove: vi.fn().mockResolvedValue(undefined) },
      memoryProviders: { resolve: async () => null },
      dataDir,
    } as unknown as RouterDeps;
    handler = new RPCHandler(createRouter(deps), {
      clientInterceptors: [
        onError((error, { path, signal }) => handleRpcError(error, path, signal)),
      ],
    });
  });

  afterAll(async () => {
    if (prisma) {
      await system.organization.deleteMany({ where: { id: { in: organizations } } });
      await system.user.deleteMany({ where: { id: { in: organizations } } });
      await prisma.$disconnect();
      await db.pool.end();
    }
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
  });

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

  /** A person's Space with a group of two bots, Alpha and Beta, led by Beta. */
  async function setup() {
    const id = randomUUID();
    organizations.push(id);
    const createdAt = new Date();
    await system.user.create({
      data: { id, name: "Ada", email: `${id}@example.test`, emailVerified: true },
    });
    await system.organization.create({ data: { id, name: "Personal", slug: id, createdAt } });
    await system.space.create({ data: { id, organizationId: id, name: "Home" } });
    await system.member.create({
      data: { id, organizationId: id, userId: id, role: "owner", createdAt },
    });
    await system.spaceMember.create({
      data: { id, spaceId: id, organizationId: id, userId: id, role: "owner", createdAt },
    });
    const bot = (name: string) =>
      system.bot.create({ data: { spaceId: id, userId: id, name, color: "primary" } });
    const alpha = await bot("Alpha");
    const beta = await bot("Beta");
    const group = await system.chatGroup.create({
      data: {
        spaceId: id,
        userId: id,
        name: "Group",
        members: { create: [{ botId: alpha.id }, { botId: beta.id }] },
        thread: { create: { spaceId: id, userId: id } },
      },
      include: { thread: true },
    });
    const actor: Actor = {
      spaceId: id,
      userId: id,
      email: `${id}@example.test`,
      isDeploymentOwner: false,
    };
    expect(await call(actor, "dozoGroupLeader/set", { groupId: group.id, botId: beta.id })).toBe(
      200,
    );
    const send = (text: string, mentions: unknown[] = []) =>
      call(actor, "threads/send", { groupId: group.id, text, mentions, clientNonce: randomUUID() });
    const runBots = async () =>
      (
        await system.run.findMany({
          where: { threadId: group.thread!.id },
          select: { botId: true },
        })
      )
        .map((run) => run.botId)
        .sort();
    return { alpha: alpha.id, beta: beta.id, send, runBots };
  }

  it("sends a message that names nobody to the leader alone", async () => {
    const { beta, send, runBots } = await setup();
    expect(await send("What should we cook tonight?")).toBe(200);
    expect(await runBots()).toEqual([beta]);
  });

  it("still sends a message naming a member to that member, not the leader", async () => {
    const { alpha, send, runBots } = await setup();
    expect(await send("What should we cook tonight?", [{ kind: "bot", id: alpha }])).toBe(200);
    expect(await runBots()).toEqual([alpha]);
  });
});

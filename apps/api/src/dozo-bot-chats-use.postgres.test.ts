import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import type { AgentRunRequest } from "@rakazo/adapter-kit";
import { MEMORY_REVISION_CONFLICT_ERROR } from "@rakazo/adapter-kit";
import {
  createRunExecutor,
  EncryptedSecretStore,
  FakeBrowserProvider,
  FakeSandboxProvider,
  LocalAgentHomeStore,
} from "@rakazo/adapters";
import type { AccountExportRecord, Actor } from "@rakazo/contracts";
import { DOZO_BOT_CHATS_LIMIT_CODE, DOZO_BOT_CHATS_MAX } from "@rakazo/contracts";
import { BACKGROUND_HELPER_TRIGGER, dozoTokenNonce } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  appendEventInTransaction,
  asSystem,
  countUnreadInboxChats,
  createDb,
  createThreadEvents,
  createThreadMessageInTransaction,
  dozoSideChatBotId,
  IsolationError,
  readAccountExport,
  runAsTenant,
  searchHistory,
} from "@rakazo/db";
import { MarkdownMemoryStore } from "@rakazo/memory";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { markAppConnected } from "./account/onboarding.js";
import { createOwnedArtifact } from "./content/artifacts.js";
import { dozoImportChat } from "./dozo-bot-chats.js";
import { dozoOwnSideChat } from "./dozo-chat-target.js";
import { queueMcpConnectedRun } from "./integrations/mcp-approval.js";
import type { RouterDeps } from "./router.js";
import { createRouter } from "./router.js";
import { handleRpcError } from "./rpc-errors.js";

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

type Snapshot = { threadId: string; messages: Array<{ id: string; blocks: unknown }> };

/** Using a bot's extra chat through the app's own routes and the run executor. */
describePostgres("using a bot's extra chat (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let handler: RPCHandler<Record<string, unknown>>;
  let deps: RouterDeps;
  let dataDir: string;
  const organizations: string[] = [];

  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
    system = asSystem(prisma);
    dataDir = await mkdtemp(join(process.cwd(), ".dozo-bot-chats-use-"));
    await system.deploymentSettings.upsert({
      where: { id: "default" },
      create: { id: "default", defaultModelProvider: "openrouter", defaultModelId: "fake" },
      update: {},
    });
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
      artifacts: { put: async () => ({ id: randomUUID() }) },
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

  /** A person with their own Space, and a bot with a computer and its main chat. */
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
    const computer = await system.computer.create({
      data: { spaceId: id, userId: id, scopeKey: id, homeKey: id, kind: "fake", state: "running" },
    });
    const bot = await system.bot.create({
      data: { spaceId: id, userId: id, name: "Chef", color: "test", computerId: computer.id },
    });
    const main = await system.thread.create({ data: { spaceId: id, userId: id, botId: bot.id } });
    const actor: Actor = {
      spaceId: id,
      userId: id,
      email: `${id}@example.test`,
      isDeploymentOwner: false,
    };
    const created = await call(actor, "dozoChats/create", { botId: bot.id, name: "Garden" });
    expect(created.status).toBe(200);
    const chatId = (created.json.chat as { id: string }).id;
    return { actor, botId: bot.id, mainId: main.id, chatId };
  }

  async function call(actor: Actor, path: string, input: unknown) {
    const { response } = await handler.handle(
      new Request(`http://127.0.0.1/rpc/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ json: input }),
      }),
      { prefix: "/rpc", context: { actor } },
    );
    const body = (await response!.json()) as { json: unknown };
    return { status: response!.status, json: body.json as Record<string, unknown> };
  }

  const send = (actor: Actor, target: object, text: string) =>
    call(actor, "threads/send", { ...target, text, clientNonce: randomUUID() });
  const snapshot = async (actor: Actor, target: object) =>
    (await call(actor, "threads/get", target)).json as unknown as Snapshot;
  const texts = (snap: Snapshot) => JSON.stringify(snap.messages.map((message) => message.blocks));

  /** A bot message in a chat, as a run's reply leaves it. */
  async function botSays(threadId: string, botId: string, spaceId: string, text: string) {
    return system.$transaction(async (tx) => {
      const blocks = [{ kind: "text" as const, text }];
      const message = await createThreadMessageInTransaction(tx, {
        threadId,
        role: "bot",
        botId,
        blocks,
      });
      await appendEventInTransaction(tx, {
        spaceId,
        threadId,
        botId,
        type: "thread.message.created",
        payload: { messageId: message.id, role: "bot", blocks },
      });
      return message;
    });
  }

  it("sends, reads and starts a run in the extra chat, and leaves the main chat as it was", async () => {
    const { actor, botId, mainId, chatId } = await setup();
    const mainBefore = await snapshot(actor, { botId });
    const sent = await send(actor, { chatBotId: botId, chatId }, "Plan the garden");
    expect(sent.status).toBe(200);
    const extra = await snapshot(actor, { chatBotId: botId, chatId });
    expect(extra.threadId).toBe(chatId);
    expect(texts(extra)).toContain("Plan the garden");
    const main = await snapshot(actor, { botId });
    expect(main.threadId).toBe(mainId);
    expect(texts(main)).not.toContain("Plan the garden");
    expect(main.messages).toEqual(mainBefore.messages);
    const runs = await system.run.findMany({ where: { botId }, select: { threadId: true } });
    expect(runs).toEqual([{ threadId: chatId }]);
    expect((await call(actor, "threads/head", { chatBotId: botId, chatId })).status).toBe(200);
  });

  it("puts a meeting recorded in the extra chat there, under the bot's own access check", async () => {
    const mine = await setup();
    const theirs = await setup();
    // What every client sends: the bot, and the chat the recording was started in.
    const record = (actor: Actor, botId: string, expectedThreadId: string) =>
      call(actor, "threads/send", {
        botId,
        expectedThreadId,
        meetingTranscript: "Ship on Monday.",
        clientNonce: randomUUID(),
      });
    expect((await record(mine.actor, mine.botId, mine.chatId)).status).toBe(200);
    const extra = await snapshot(mine.actor, { chatBotId: mine.botId, chatId: mine.chatId });
    expect(texts(extra)).toContain("Ship on Monday.");
    expect(texts(await snapshot(mine.actor, { botId: mine.botId }))).not.toContain(
      "Ship on Monday.",
    );
    const runs = await system.run.findMany({
      where: { botId: mine.botId },
      select: { threadId: true },
    });
    expect(runs).toEqual([{ threadId: mine.chatId }]);
    // Someone else's bot, another bot's chat, and an archived chat all refuse it.
    expect((await record(theirs.actor, mine.botId, mine.chatId)).status).not.toBe(200);
    expect((await record(theirs.actor, theirs.botId, mine.chatId)).status).not.toBe(200);
    await call(mine.actor, "dozoChats/archive", { chatId: mine.chatId, archived: true });
    expect((await record(mine.actor, mine.botId, mine.chatId)).status).not.toBe(200);
    expect(await system.message.count({ where: { threadId: mine.chatId, role: "user" } })).toBe(1);
  });

  it("refuses stale extra chat sends, meetings and side chats after a switch to private mode", async () => {
    const { actor, botId, chatId, mainId } = await setup();
    await botSays(chatId, botId, actor.spaceId, "Anchor");
    const { id: messageId } = await system.message.findFirstOrThrow({
      where: { threadId: chatId },
    });
    const start = () =>
      call(actor, "threads/startSideChat", { botId, messageId, clientNonce: randomUUID() });
    const started = await start();
    expect(started.status).toBe(200);
    const sideThreadId = started.json.id as string;
    const ownSide = () =>
      runAsTenant(actor, () => dozoOwnSideChat(prisma, actor, botId, sideThreadId));
    expect(await ownSide()).toBe(true);
    const stored = randomUUID();
    const remove = vi.fn(async () => undefined);
    const put = vi.fn(async () => {
      // The audience changed after preflight but before the row could be committed.
      await system.bot.update({ where: { id: botId }, data: { conversationMode: "private" } });
      return { id: stored };
    });
    const upload = () =>
      runAsTenant(actor, () =>
        createOwnedArtifact({ prisma, artifacts: { put, remove } as never }, actor, {
          botId,
          expectedThreadId: sideThreadId,
          name: "stale.txt",
          mimeType: "text/plain",
          contentBase64: Buffer.from("private").toString("base64"),
        }),
      );
    await expect(upload()).rejects.toBeInstanceOf(IsolationError);
    expect(remove).toHaveBeenCalledWith(stored, expect.anything());
    expect(await system.artifact.count({ where: { botId } })).toBe(0);
    await expect(ownSide()).rejects.toBeInstanceOf(IsolationError);
    put.mockClear();
    await expect(upload()).rejects.toBeInstanceOf(IsolationError);
    expect(put).not.toHaveBeenCalled();
    expect((await start()).status).toBe(404);
    expect((await call(actor, "threads/get", { botId, sideThreadId })).status).toBe(404);
    expect((await send(actor, { botId, sideThreadId }, "Old side")).status).toBe(404);
    expect((await send(actor, { chatBotId: botId, chatId }, "Old extra")).status).toBe(404);
    const meeting = await call(actor, "threads/send", {
      botId,
      expectedThreadId: chatId,
      meetingTranscript: "Old meeting",
      clientNonce: randomUUID(),
    });
    expect(meeting.status).toBe(409);
    const own = await snapshot(actor, { botId });
    expect(own.messages).toEqual([]);
    expect((await send(actor, { botId, expectedThreadId: own.threadId }, "Private")).status).toBe(
      200,
    );
    expect(await system.run.findMany({ where: { botId }, select: { threadId: true } })).toEqual([
      { threadId: own.threadId },
    ]);
    expect(
      await system.message.count({
        where: { threadId: { in: [chatId, sideThreadId, mainId] }, role: "user" },
      }),
    ).toBe(0);
  });

  async function routineAfterPrivateSwitch() {
    const { actor, botId, chatId } = await setup();
    const created = await call(actor, "routines/create", {
      botId,
      name: "Digest",
      prompt: "Summarize",
      crons: ["0 9 * * *"],
    });
    expect(created.status).toBe(200);
    const routineId = created.json.id as string;
    const set = (id: string | null) =>
      call(actor, "dozoChats/setRoutineChat", { routineId, chatId: id });
    expect((await set(chatId)).status).toBe(200);
    await system.bot.update({ where: { id: botId }, data: { conversationMode: "private" } });
    return { actor, botId, chatId, routineId, set };
  }

  it("hides a routine's shared destination in private mode without losing it", async () => {
    const { actor, botId, chatId, routineId, set } = await routineAfterPrivateSwitch();
    const read = () => call(actor, "dozoChats/routineChat", { routineId });
    expect(await read()).toEqual({ status: 200, json: { chatId: null, editable: false } });
    expect((await set(chatId)).status).toBe(404);
    expect((await set(null)).status).toBe(404);
    await system.bot.update({ where: { id: botId }, data: { conversationMode: "shared" } });
    expect((await read()).json).toEqual({ chatId, editable: true });
  });

  it("refuses a routine mention without text in a now private bot's old extra chat", async () => {
    const { actor, botId, chatId, routineId } = await routineAfterPrivateSwitch();
    const mention = await call(actor, "threads/sendWithRoutines", {
      chatBotId: botId,
      chatId,
      routineIds: [routineId],
      clientNonce: randomUUID(),
    });
    expect(mention.status).toBe(404);
    expect(await system.run.count({ where: { botId } })).toBe(0);
  });

  it("runs Run now in the member's main chat after the bot becomes private", async () => {
    const { actor, botId, routineId } = await routineAfterPrivateSwitch();
    const own = await snapshot(actor, { botId });
    const manual = await call(actor, "routines/testRun", { routineId, clientNonce: randomUUID() });
    expect(manual.status).toBe(200);
    expect(await system.run.findMany({ where: { botId }, select: { threadId: true } })).toEqual([
      { threadId: own.threadId },
    ]);
  });

  it("keeps two chats of one bot working side by side", async () => {
    const { actor, botId, mainId, chatId } = await setup();
    const [main, extra] = await Promise.all([
      send(actor, { botId }, "Main question"),
      send(actor, { chatBotId: botId, chatId }, "Garden question"),
    ]);
    expect([main.status, extra.status]).toEqual([200, 200]);
    const runs = await system.run.findMany({
      where: { botId },
      select: { threadId: true, status: true },
      orderBy: { createdAt: "asc" },
    });
    expect(runs.map((run) => run.threadId).sort()).toEqual([chatId, mainId].sort());
    expect(texts(await snapshot(actor, { botId }))).not.toContain("Garden question");
    expect(texts(await snapshot(actor, { chatBotId: botId, chatId }))).not.toContain(
      "Main question",
    );
  });

  it("refuses another bot's or another Space's chat, never answering with the main chat", async () => {
    const mine = await setup();
    const theirs = await setup();
    // Another bot's chat named under my bot.
    expect(
      (await call(mine.actor, "threads/get", { chatBotId: mine.botId, chatId: theirs.chatId }))
        .status,
    ).toBe(404);
    // My chat, asked for by someone else under their own bot and under mine.
    expect(
      (await call(theirs.actor, "threads/get", { chatBotId: theirs.botId, chatId: mine.chatId }))
        .status,
    ).toBe(404);
    expect(
      (await call(theirs.actor, "threads/get", { chatBotId: mine.botId, chatId: mine.chatId }))
        .status,
    ).toBe(404);
    expect(
      (await send(theirs.actor, { chatBotId: mine.botId, chatId: mine.chatId }, "hi")).status,
    ).toBe(404);
    expect(await system.message.count({ where: { threadId: mine.chatId } })).toBe(0);
  });

  it("keeps unread, read and snooze per chat, and leaves extra chats out of the phone's badge", async () => {
    const { actor, botId, mainId, chatId } = await setup();
    await botSays(chatId, botId, actor.spaceId, "Tomatoes need sun.");
    const listed = async () =>
      (
        (await call(actor, "dozoChats/list", {})).json.chats as Array<{
          id: string;
          unread: boolean;
          snoozedUntil: string | null;
        }>
      )[0]!;
    expect(await listed()).toMatchObject({ id: chatId, unread: true, snoozedUntil: null });
    const inbox = () =>
      countUnreadInboxChats(prisma, { userId: actor.userId, spaceId: actor.spaceId });
    // The push badge counts what the phone can open; it shows a bot's main chat only.
    expect(await inbox()).toBe(0);
    await botSays(mainId, botId, actor.spaceId, "Main chat news.");
    expect(await inbox()).toBe(1);
    expect((await call(actor, "threads/markRead", { chatBotId: botId, chatId })).status).toBe(200);
    expect((await listed()).unread).toBe(false);
    expect((await call(actor, "threads/markUnread", { chatBotId: botId, chatId })).status).toBe(
      200,
    );
    expect((await listed()).unread).toBe(true);
    const until = new Date(Date.now() + 3_600_000).toISOString();
    expect((await call(actor, "threads/snooze", { chatBotId: botId, chatId, until })).status).toBe(
      200,
    );
    expect(Date.parse((await listed()).snoozedUntil ?? "")).toBe(Date.parse(until));
    expect(
      (await call(actor, "threads/snooze", { chatBotId: botId, chatId, until: null })).status,
    ).toBe(200);
    expect(await inbox()).toBe(1);
  });

  it("finds the extra chat's messages in search, naming the chat", async () => {
    const { actor, botId, chatId } = await setup();
    await botSays(chatId, botId, actor.spaceId, "Basil grows well beside tomatoes.");
    const { hits } = (await call(actor, "search/query", { q: "basil" })).json as {
      hits: Array<{ kind: string; botId?: string; chatId?: string }>;
    };
    expect(hits).toContainEqual(expect.objectContaining({ kind: "message", botId, chatId }));
  });

  it("finds text in the open chat alone: an extra chat by its bot and id, a bot's id its main chat", async () => {
    const { actor, botId, mainId, chatId } = await setup();
    const other = await setup();
    const extra = await botSays(chatId, botId, actor.spaceId, "Saffron in the extra chat.");
    const main = await botSays(mainId, botId, actor.spaceId, "Saffron in the main chat.");
    await botSays(other.chatId, other.botId, other.actor.spaceId, "Saffron elsewhere.");
    const find = async (filter: Record<string, string>, as = actor) => {
      const answer = await call(as, "search/query", { q: "saffron", ...filter });
      return answer.status === 200
        ? (answer.json as { hits: { messageId?: string }[] }).hits.map((hit) => hit.messageId)
        : answer.status;
    };
    expect((await find({})) as string[]).toEqual(expect.arrayContaining([extra.id, main.id]));
    expect(await find({ botId, chatId })).toEqual([extra.id]);
    expect(await find({ botId })).toEqual([main.id]);
    // Another bot's chat, and another person's, are never found under this one.
    expect(await find({ botId, chatId: other.chatId })).toEqual([]);
    expect(await find({ botId, chatId }, other.actor)).toEqual([]);
    expect(await find({ chatId })).toBe(400);
  });

  it("offers revision and exports in the extra chat; clearing it is refused", async () => {
    const { actor, botId, mainId, chatId } = await setup();
    await botSays(chatId, botId, actor.spaceId, "Water at dawn.");
    await botSays(mainId, botId, actor.spaceId, "Main chat words.");
    expect((await call(actor, "dozoMessages/revisable", { threadId: chatId })).status).toBe(200);
    const exported = await call(actor, "dozoChatExport/markdown", { chatBotId: botId, chatId });
    expect(exported.json.markdown).toContain("Water at dawn.");
    expect(exported.json.markdown).not.toContain("Main chat words.");
    const cleared = await call(actor, "threads/clear", { chatBotId: botId, chatId });
    expect(cleared.status).toBe(400);
    expect(cleared.json).toMatchObject({ code: "dozo_extra_chat_unsupported" });
    expect(await system.message.count({ where: { threadId: chatId } })).toBe(1);
    expect(await system.message.count({ where: { threadId: mainId } })).toBe(1);
  });

  it("takes the extra chats and their messages into the account archive", async () => {
    const { actor, botId, chatId } = await setup();
    await botSays(chatId, botId, actor.spaceId, "Compost in autumn.");
    const source = await readAccountExport(prisma, actor.userId);
    const records: AccountExportRecord[] = [];
    for await (const record of source.spaces[0]!.records()) records.push(record);
    expect(records).toContainEqual(
      expect.objectContaining({
        type: "thread",
        id: chatId,
        botId: null,
        dozoChat: { botId, name: "Garden", archivedAt: null },
      }),
    );
    expect(records).toContainEqual(expect.objectContaining({ type: "message", threadId: chatId }));
  });

  it("runs a turn in the extra chat on that chat's history, with its tool step and its question card", async () => {
    const { actor, botId, mainId, chatId } = await setup();
    await botSays(mainId, botId, actor.spaceId, "Main chat only.");
    await botSays(chatId, botId, actor.spaceId, "Earlier garden note.");
    await send(actor, { chatBotId: botId, chatId }, "Which seeds first?");
    const run = await system.run.findFirstOrThrow({ where: { threadId: chatId } });
    const requests: AgentRunRequest[] = [];
    const runtime = {
      describe: () => ({
        id: "dozo-chat-fixture",
        contractVersion: "1",
        adapterVersion: "0.1.0",
        capabilities: { streaming: true, compaction: false, tools: true, scripted: false },
      }),
      abort: async () => undefined,
      async *run(request: AgentRunRequest) {
        requests.push(request);
        yield {
          type: "tool" as const,
          name: "web_search",
          args: { q: "seeds" },
          executionId: "e1",
        };
        yield { type: "ask" as const, text: "Indoors or outdoors?" };
      },
    };
    const executor = createRunExecutor({
      prisma,
      events: deps.events,
      jobs: deps.jobs,
      sandbox: new FakeSandboxProvider(),
      browser: new FakeBrowserProvider(),
      runtime,
      home: new LocalAgentHomeStore(dataDir),
      memory: new MarkdownMemoryStore(prisma),
      memoryProviders: { resolve: async () => null },
      secretStore: new EncryptedSecretStore("fake-fixture-encryption-key"),
      secrets: [],
      deploymentModelKey: "fake-fixture-model-key",
      deploymentModelConfigured: true,
      dataDir,
    } as unknown as Parameters<typeof createRunExecutor>[0]);
    await runAsTenant(actor, () => executor.continueRun(run.id, "chat-worker"));
    expect(requests).toHaveLength(1);
    expect(requests[0]!.prompt).toContain("Which seeds first?");
    // Its history is the extra chat's, never the main chat's.
    const request = JSON.stringify(requests[0]);
    expect(JSON.stringify(requests[0]!.history)).toContain("Earlier garden note.");
    expect(request).not.toContain("Main chat only.");
    const extra = await snapshot(actor, { chatBotId: botId, chatId });
    // The tool call is recorded on the extra chat. Its step joins the reply the run saves when it
    // goes on, so it is not a message of its own while the run waits for the answer.
    expect(
      await system.event.count({
        where: { threadId: chatId, runId: run.id, type: "agent.tool.called" },
      }),
    ).toBe(1);
    expect(texts(extra)).toContain("Indoors or outdoors?");
    expect(texts(await snapshot(actor, { botId }))).not.toContain("Indoors or outdoors?");
    expect((await system.run.findUniqueOrThrow({ where: { id: run.id } })).status).toBe(
      "waiting_input",
    );
    const card = await system.message.findFirstOrThrow({
      where: { threadId: chatId, runId: run.id, role: "bot" },
      orderBy: { seq: "desc" },
    });
    const answered = await call(actor, "threads/answer", {
      chatBotId: botId,
      chatId,
      runId: run.id,
      messageId: card.id,
      answer: "Indoors",
    });
    expect(answered.status).toBe(200);
    // The answer went to that chat's card, and nothing reached the main chat.
    expect(texts(await snapshot(actor, { chatBotId: botId, chatId }))).toContain("Indoors");
    expect(texts(await snapshot(actor, { botId }))).not.toContain("Indoors");
  });

  it("refuses an extra chat named beside botId, writing nowhere (the shape an old API would misread)", async () => {
    const { actor, botId, mainId, chatId } = await setup();
    expect((await send(actor, { botId, chatId }, "Wrong shape")).status).toBe(400);
    expect((await call(actor, "threads/get", { botId, chatId })).status).toBe(400);
    expect((await send(actor, { chatBotId: botId }, "No chat")).status).toBe(400);
    expect(await system.message.count({ where: { threadId: { in: [mainId, chatId] } } })).toBe(0);
  });

  it("refuses another bot's extra chat in the same Space", async () => {
    const { actor, botId, chatId } = await setup();
    const other = await system.bot.create({
      data: { spaceId: actor.spaceId, userId: actor.userId, name: "Scout", color: "test" },
    });
    await system.thread.create({
      data: { spaceId: actor.spaceId, userId: actor.userId, botId: other.id },
    });
    expect((await call(actor, "threads/get", { chatBotId: other.id, chatId })).status).toBe(404);
    expect((await send(actor, { chatBotId: other.id, chatId }, "Hi")).status).toBe(404);
    expect((await call(actor, "threads/get", { chatBotId: botId, chatId })).status).toBe(200);
    expect(await system.message.count({ where: { threadId: chatId } })).toBe(0);
  });

  it("keeps an archived extra chat readable, takes nothing new into it, and leaves it out of search", async () => {
    const { actor, botId, chatId } = await setup();
    await botSays(chatId, botId, actor.spaceId, "Rosemary likes dry soil.");
    await call(actor, "dozoChats/archive", { chatId, archived: true });
    expect((await send(actor, { chatBotId: botId, chatId }, "Still there?")).status).toBe(404);
    const read = await call(actor, "threads/get", { chatBotId: botId, chatId });
    expect(read.status).toBe(200);
    expect(JSON.stringify(read.json)).toContain("Rosemary");
    const { hits } = (await call(actor, "search/query", { q: "rosemary" })).json as {
      hits: unknown[];
    };
    expect(hits).toEqual([]);
  });

  it("clears the main chat's own helper threads, and not one an extra chat's helper is working in", async () => {
    const { actor, botId, mainId, chatId } = await setup();
    await botSays(mainId, botId, actor.spaceId, "Main asks for help.");
    await botSays(chatId, botId, actor.spaceId, "Extra asks for help.");
    const helper = async (sourceThreadId: string, text: string) => {
      const source = await system.message.findFirstOrThrow({ where: { threadId: sourceThreadId } });
      const thread = await system.thread.create({
        data: { spaceId: actor.spaceId, userId: actor.userId, helperBotId: botId },
      });
      const owner = { spaceId: actor.spaceId, userId: actor.userId, botId, threadId: thread.id };
      const run = await system.run.create({
        data: {
          ...owner,
          prompt: text,
          trigger: BACKGROUND_HELPER_TRIGGER,
          sourceMessageId: source.id,
          status: "running",
        },
      });
      await botSays(thread.id, botId, actor.spaceId, text);
      return { threadId: thread.id, runId: run.id };
    };
    const mainHelper = await helper(mainId, "Main helper notes.");
    const extraHelper = await helper(chatId, "Extra helper notes.");
    expect((await call(actor, "threads/clear", { botId })).status).toBe(200);
    expect(await system.message.count({ where: { threadId: mainHelper.threadId } })).toBe(0);
    expect(await system.message.count({ where: { threadId: extraHelper.threadId } })).toBe(1);
    expect((await system.run.findUniqueOrThrow({ where: { id: extraHelper.runId } })).status).toBe(
      "running",
    );
    expect(await system.message.count({ where: { threadId: chatId } })).toBe(1);
  });

  it("finds an extra chat's history from it, and all the bot's chats across them", async () => {
    const { actor, botId, mainId, chatId } = await setup();
    await botSays(mainId, botId, actor.spaceId, "Lavender in the main chat.");
    await botSays(chatId, botId, actor.spaceId, "Lavender in the garden chat.");
    const scope = { spaceId: actor.spaceId, threadId: chatId, botId, allowMyChats: true };
    const texts = async (where: "this_chat" | "my_chats") =>
      JSON.stringify(
        await runAsTenant(actor, () =>
          searchHistory(prisma, scope, { query: "lavender", scope: where } as never),
        ),
      );
    const here = await texts("this_chat");
    expect(here).toContain("garden chat");
    expect(here).not.toContain("main chat");
    const everywhere = await texts("my_chats");
    expect(everywhere).toContain("garden chat");
    expect(everywhere).toContain("main chat");
    // Another Space's search never reaches them.
    const stranger = await setup();
    const theirs = JSON.stringify(
      await runAsTenant(stranger.actor, () =>
        searchHistory(prisma, { ...scope, spaceId: stranger.actor.spaceId }, {
          query: "lavender",
          scope: "my_chats",
        } as never),
      ),
    );
    expect(theirs).not.toContain("Lavender");
  });

  it("lets two chats of one bot write the same memory file at once without losing a write", async () => {
    const { actor, botId, mainId, chatId } = await setup();
    const store = new MarkdownMemoryStore(prisma);
    const context = {
      ...actor,
      operationId: "memory",
      traceId: "memory",
      signal: new AbortController().signal,
    };
    const write = (threadId: string, content: string, expectedRevision?: number) =>
      runAsTenant(actor, () =>
        store.commit(
          {
            scope: "bot",
            botId,
            path: "garden.md",
            content,
            sourceThreadId: threadId,
            expectedRevision,
          },
          context as never,
        ),
      );
    await Promise.all([
      write(mainId, "From the main chat."),
      write(chatId, "From the garden chat."),
    ]);
    const doc = await system.memoryDocument.findFirstOrThrow({
      where: { botId, path: "garden.md" },
    });
    expect(doc.revision).toBe(2);
    const revisions = await system.memoryRevision.findMany({
      where: { documentId: doc.id },
      orderBy: { revision: "asc" },
    });
    expect(revisions.map((row) => row.sourceThreadId).sort()).toEqual([chatId, mainId].sort());
    // A write that read an older revision is refused, from either chat, never silently lost.
    const raced = await Promise.allSettled([write(mainId, "A", 2), write(chatId, "B", 2)]);
    expect(raced.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const refused = raced.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(String(refused.reason)).toContain(MEMORY_REVISION_CONFLICT_ERROR);
  });

  it("holds an imported archive to the chat limits, and deleting the Space takes every extra chat", async () => {
    const { actor, botId, chatId } = await setup();
    await botSays(chatId, botId, actor.spaceId, "Mulch in spring.");
    for (let i = 1; i < DOZO_BOT_CHATS_MAX; i += 1) {
      expect((await call(actor, "dozoChats/create", { botId, name: `Chat ${i}` })).status).toBe(
        200,
      );
    }
    const imported = (archivedAt: string | null) =>
      runAsTenant(actor, () =>
        dozoImportChat(prisma, {
          spaceId: actor.spaceId,
          userId: actor.userId,
          botId,
          chat: { name: "From the archive", archivedAt },
          thread: {
            historyCompactedUpToSeq: null,
            historyCompactionSummary: null,
            createdAt: new Date().toISOString(),
          },
        }),
      );
    await system.bot.update({ where: { id: botId }, data: { conversationMode: "private" } });
    await expect(imported(new Date().toISOString())).rejects.toBeInstanceOf(IsolationError);
    await system.bot.update({ where: { id: botId }, data: { conversationMode: "shared" } });
    await expect(imported(null)).rejects.toMatchObject({ code: DOZO_BOT_CHATS_LIMIT_CODE });
    expect(await imported(new Date().toISOString())).toEqual(expect.any(String));
    const chats = await system.$queryRaw<{ threadId: string }[]>`
      SELECT "threadId" FROM dozo_bot_chats WHERE "botId" = ${botId}`;
    expect(chats).toHaveLength(DOZO_BOT_CHATS_MAX + 1);
    await system.space.delete({ where: { id: actor.spaceId } });
    const ids = chats.map((row) => row.threadId);
    expect(await system.thread.count({ where: { id: { in: ids } } })).toBe(0);
    expect(await system.message.count({ where: { threadId: { in: ids } } })).toBe(0);
    expect(
      await system.$queryRaw<unknown[]>`SELECT 1 FROM dozo_bot_chats WHERE "botId" = ${botId}`,
    ).toEqual([]);
  });

  it("refuses an extra chat as the target of an attachment, writing none", async () => {
    const { actor, botId, chatId } = await setup();
    const target = { chatBotId: botId, chatId };
    const created = await call(actor, "artifacts/create", {
      ...target,
      name: "notes.txt",
      mimeType: "text/plain",
      contentBase64: Buffer.from("hi").toString("base64"),
    });
    expect(created.status).toBe(400);
    expect(created.json).toMatchObject({ code: "dozo_extra_chat_not_a_target" });
    expect((await call(actor, "artifacts/get", { ...target, artifactId: "a-1" })).status).toBe(400);
    expect(await system.artifact.count({ where: { spaceId: actor.spaceId } })).toBe(0);
  });

  it("goes on in the extra chat once the app or the server its card asked for is connected", async () => {
    const { actor, botId, mainId, chatId } = await setup();
    await send(actor, { chatBotId: botId, chatId }, "What is on my calendar?");
    const asked = await system.run.findFirstOrThrow({ where: { threadId: chatId } });
    await system.run.update({ where: { id: asked.id }, data: { status: "completed" } });
    const card = await system.$transaction((tx) =>
      createThreadMessageInTransaction(tx, {
        threadId: chatId,
        role: "bot",
        botId,
        runId: asked.id,
        blocks: [
          {
            kind: "app_connect",
            connectorId: "fixture",
            provider: "calendar",
            name: "Calendar",
            description: "",
            logo: null,
            status: "pending",
          },
        ],
      }),
    );
    const catalog = async () => [
      { connectorId: "fixture", slug: "calendar", name: "Calendar", connected: true },
    ];
    const connectApp = () =>
      runAsTenant(actor, () =>
        markAppConnected(
          {
            ...deps,
            connectors: { defaultConnectorId: "fixture", managed: () => ({ catalog }) },
          } as unknown as Parameters<typeof markAppConnected>[0],
          actor,
          botId,
          "calendar",
          "fixture",
          chatId,
          card.id,
        ),
      );
    await connectApp();
    const goesOn = await system.run.findFirstOrThrow({ where: { botId, trigger: "follow_up" } });
    expect(goesOn).toMatchObject({ threadId: chatId, status: "queued", userId: actor.userId });
    expect(texts(await snapshot(actor, { chatBotId: botId, chatId }))).toContain(
      '"status":"connected"',
    );

    await system.run.update({ where: { id: goesOn.id }, data: { status: "completed" } });
    const server = await system.mcpServer.create({
      data: {
        spaceId: actor.spaceId,
        userId: actor.userId,
        slug: "tracker",
        name: "Tracker",
        transport: "streamable_http",
        endpoint: "https://mcp.tracker.example.test/mcp",
      },
    });
    const connectServer = () =>
      runAsTenant(actor, () =>
        prisma.$transaction((tx) =>
          queueMcpConnectedRun(tx, actor, { botId, serverId: server.id, threadId: chatId }),
        ),
      );
    const runId = await connectServer();
    expect(await system.run.findUniqueOrThrow({ where: { id: runId! } })).toMatchObject({
      threadId: chatId,
      status: "queued",
    });
    expect(await system.run.count({ where: { threadId: mainId } })).toBe(0);

    // An archived chat takes no new turn.
    await call(actor, "dozoChats/archive", { chatId, archived: true });
    expect(await connectServer()).toBeNull();
    await expect(connectApp()).rejects.toThrow();
  });

  it("says on the live event that a message came in with a token, in both of the bot's chats", async () => {
    const { actor, botId, mainId, chatId } = await setup();
    for (const [target, threadId] of [
      [{ botId }, mainId],
      [{ chatBotId: botId, chatId }, chatId],
    ] as const) {
      // The first starts a run; the second arrives while it is waiting to start.
      for (const text of ["First", "Second"]) {
        const clientNonce = dozoTokenNonce(randomUUID());
        expect((await call(actor, "threads/send", { ...target, text, clientNonce })).status).toBe(
          200,
        );
      }
      await send(actor, target, "Typed in the app");
      const events = await system.event.findMany({
        where: { threadId, type: "thread.message.created" },
        orderBy: { seq: "asc" },
        select: { payload: true },
      });
      expect(
        events.map(({ payload }) => (payload as { dozoViaToken?: true }).dozoViaToken),
      ).toEqual([true, true, undefined]);
    }
  });

  it("stops a turn working in an extra chat when it is archived, and still lets it be stopped", async () => {
    const { actor, botId, chatId } = await setup();
    expect((await send(actor, { chatBotId: botId, chatId }, "Plan the beds")).status).toBe(200);
    const run = await system.run.findFirstOrThrow({ where: { threadId: chatId } });
    expect(["queued", "running"]).toContain(run.status);
    expect((await call(actor, "dozoChats/archive", { chatId, archived: true })).status).toBe(200);
    expect((await system.run.findUniqueOrThrow({ where: { id: run.id } })).status).toBe(
      "cancelled",
    );
    expect((await call(actor, "threads/stop", { chatBotId: botId, chatId })).status).toBe(200);
  });

  it("leaves an archived extra chat out of the bot's search across its chats, as search does", async () => {
    const { actor, botId, mainId, chatId } = await setup();
    await botSays(chatId, botId, actor.spaceId, "Thyme by the door.");
    await botSays(mainId, botId, actor.spaceId, "Thyme in the main chat.");
    await call(actor, "dozoChats/archive", { chatId, archived: true });
    const found = JSON.stringify(
      await runAsTenant(actor, () =>
        searchHistory(
          prisma,
          { spaceId: actor.spaceId, threadId: mainId, botId, allowMyChats: true },
          { query: "thyme", scope: "my_chats" } as never,
        ),
      ),
    );
    expect(found).toContain("main chat");
    expect(found).not.toContain("by the door");
  });

  it("answers a side chat opened in the extra chat as the bot, for the person who opened it", async () => {
    const { actor, botId, mainId, chatId } = await setup();
    await botSays(chatId, botId, actor.spaceId, "Thyme likes a dry bed.");
    const anchor = await system.message.findFirstOrThrow({ where: { threadId: chatId } });
    const started = await call(actor, "threads/startSideChat", {
      botId,
      messageId: anchor.id,
      clientNonce: randomUUID(),
    });
    expect(started.status).toBe(200);
    const sideThreadId = started.json.id as string;
    expect(await dozoSideChatBotId(system, sideThreadId)).toBe(botId);
    expect(await dozoSideChatBotId(system, chatId)).toBeNull();

    const side = { botId, sideThreadId };
    expect((await send(actor, side, "How dry?")).status).toBe(200);
    expect(
      await system.run.findMany({ where: { botId }, select: { threadId: true, botId: true } }),
    ).toEqual([{ threadId: sideThreadId, botId }]);
    const shown = await snapshot(actor, side);
    expect(shown.threadId).toBe(sideThreadId);
    expect(texts(shown)).toContain("How dry?");
    expect(texts(await snapshot(actor, { chatBotId: botId, chatId }))).not.toContain("How dry?");
    expect(texts(await snapshot(actor, { botId }))).not.toContain("How dry?");
    expect((await call(actor, "threads/sideChats", { botId })).json).toMatchObject([
      { id: sideThreadId, messageId: anchor.id },
    ]);
    // A file sent there belongs to that person alone, as in a side chat of the main chat.
    const upload = {
      botId,
      expectedThreadId: sideThreadId,
      name: "bed.txt",
      mimeType: "text/plain",
      contentBase64: Buffer.from("bed").toString("base64"),
    };
    const file = await call(actor, "artifacts/create", upload);
    expect(file.status).toBe(200);
    const id = file.json.id as string;
    expect(await system.artifact.findUnique({ where: { id } })).toMatchObject({
      memberUserId: actor.userId,
    });

    // Another bot of the Space, and another person, do not reach it.
    const second = await system.bot.create({
      data: { spaceId: actor.spaceId, userId: actor.userId, name: "Other", color: "test" },
    });
    await system.thread.create({
      data: { spaceId: actor.spaceId, userId: actor.userId, botId: second.id },
    });
    const theirs = await setup();
    expect((await call(actor, "threads/get", { botId: second.id, sideThreadId })).status).not.toBe(
      200,
    );
    expect((await call(theirs.actor, "threads/get", side)).status).not.toBe(200);
    const wrongBot = { ...upload, botId: second.id };
    expect((await call(actor, "artifacts/create", wrongBot)).status).not.toBe(200);
    const foreign = { ...upload, botId: theirs.botId };
    expect((await call(theirs.actor, "artifacts/create", foreign)).status).not.toBe(200);
    expect(
      (await call(theirs.actor, "threads/get", { botId: theirs.botId, sideThreadId })).status,
    ).not.toBe(200);

    // The database holds a side chat to its one owner, and keeps an extra chat an extra chat.
    await expect(
      system.thread.update({ where: { id: sideThreadId }, data: { helperBotId: botId } }),
    ).rejects.toThrow(/threads_owner_chk/);
    await botSays(mainId, botId, actor.spaceId, "In the main chat.");
    const inMain = await system.message.findFirstOrThrow({ where: { threadId: mainId } });
    await expect(
      system.thread.update({
        where: { id: chatId },
        data: { memberUserId: actor.userId, sideChatOfMessageId: inMain.id },
      }),
    ).rejects.toThrow(/threads_owner_chk/);

    // An archived chat takes nothing new, and deleting the chat deletes its side chats.
    await call(actor, "dozoChats/archive", { chatId, archived: true });
    expect((await send(actor, side, "Still there?")).status).not.toBe(200);
    expect((await call(actor, "artifacts/create", upload)).status).not.toBe(200);
    expect(await system.artifact.count({ where: { spaceId: actor.spaceId } })).toBe(1);
    await system.thread.delete({ where: { id: chatId } });
    expect(await system.thread.findUnique({ where: { id: sideThreadId } })).toBeNull();
  });
});

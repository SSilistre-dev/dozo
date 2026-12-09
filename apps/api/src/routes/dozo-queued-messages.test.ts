import type { Actor } from "@rakazo/contracts";
import { MODEL_REQUIRED_SEND_ERROR } from "@rakazo/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RouterContext } from "./context.js";
import { queuedMessageRoutes } from "./dozo-queued-messages.js";

const mocks = vi.hoisted(() => ({
  wakeRun: vi.fn(),
  dozoStartQueued: vi.fn(),
  queueStartJob: vi.fn((chat: unknown) => ({ name: "dozo.queue-start", payload: chat })),
  resolveThreadTarget: vi.fn(),
  assertTeachingSendAllowed: vi.fn(),
  modelSetup: vi.fn(),
  botsRunOwnModels: vi.fn(),
  db: {
    createPendingSteeringRun: vi.fn(),
    editQueuedMessage: vi.fn(),
    enqueueMessage: vi.fn(),
    listQueuedMessages: vi.fn(),
    loadSpaceContentKeys: vi.fn(),
    removeQueuedMessage: vi.fn(),
    reorderQueuedMessages: vi.fn(),
    sendQueuedMessageNow: vi.fn(),
  },
}));

vi.mock("@rakazo/adapters", () => ({
  wakeRun: mocks.wakeRun,
  dozoStartQueued: mocks.dozoStartQueued,
  queueStartJob: mocks.queueStartJob,
}));
vi.mock("@rakazo/db", () => mocks.db);
vi.mock("../threads/thread-target.js", () => ({ resolveThreadTarget: mocks.resolveThreadTarget }));
vi.mock("../bots/taught-skills.js", () => ({
  assertTeachingSendAllowed: mocks.assertTeachingSendAllowed,
}));
vi.mock("./shared.js", () => ({
  modelSetup: mocks.modelSetup,
  botsRunOwnModels: mocks.botsRunOwnModels,
}));

type Handler = (args: { context: { actor: Actor }; input: Record<string, unknown> }) => unknown;

const actor = { userId: "me", spaceId: "space-1" } as Actor;
const chat = { spaceId: "space-1", threadId: "thread-1", botId: "bot-1" };
const own = (id: string) => ({ id, spaceId: "space-1", userId: "me" });

function setup() {
  const deps = {
    prisma: { fake: true },
    jobs: { enqueue: vi.fn(), enqueueIn: vi.fn() },
    events: { publishSpaceChange: vi.fn(), notify: vi.fn() },
  };
  const authed = {
    dozoQueue: new Proxy({}, { get: () => ({ handler: (handler: Handler) => handler }) }),
  };
  const routes = queuedMessageRoutes({
    deps,
    authed,
  } as unknown as RouterContext) as unknown as Record<string, Handler>;
  const call = (name: string, input: Record<string, unknown>) =>
    routes[name]!({ context: { actor }, input });
  return { call, deps };
}

describe("queued message routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveThreadTarget.mockResolvedValue({
      kind: "bot",
      botId: "bot-1",
      threadId: "thread-1",
    });
    mocks.modelSetup.mockResolvedValue({ needsModel: false });
  });

  it("lists the caller's own queued messages in the bot's chat", async () => {
    const { call, deps } = setup();
    mocks.db.listQueuedMessages.mockResolvedValue([{ id: "q1", text: "Next" }]);
    expect(await call("queued", { botId: "bot-1" })).toEqual({
      messages: [{ id: "q1", text: "Next" }],
    });
    expect(mocks.resolveThreadTarget).toHaveBeenCalledWith(deps.prisma, actor, { botId: "bot-1" });
    expect(mocks.db.listQueuedMessages).toHaveBeenCalledWith(deps.prisma, {
      ...chat,
      userId: "me",
    });
  });

  it("queues with the chat's backup job, starts it after commit, and signals the change", async () => {
    const { call, deps } = setup();
    mocks.db.enqueueMessage.mockImplementationOnce(async (_db, _input, recordBackup) => {
      await recordBackup("tx");
      return { id: "q1" };
    });
    expect(await call("enqueue", { botId: "bot-1", text: "Later" })).toEqual({ id: "q1" });
    expect(mocks.db.enqueueMessage).toHaveBeenCalledWith(
      deps.prisma,
      { ...chat, userId: "me", text: "Later" },
      expect.any(Function),
    );
    expect(deps.jobs.enqueueIn).toHaveBeenCalledWith("tx", {
      name: "dozo.queue-start",
      payload: chat,
    });
    expect(mocks.dozoStartQueued).toHaveBeenCalledWith(deps, chat);
    expect(deps.events.publishSpaceChange).toHaveBeenCalledWith("space-1", "runs");
  });

  it("refuses to queue what a send would refuse, before writing", async () => {
    const { call } = setup();
    mocks.modelSetup.mockResolvedValue({ needsModel: true });
    mocks.botsRunOwnModels.mockResolvedValue(false);
    await expect(call("enqueue", { botId: "bot-1", text: "x" })).rejects.toThrow(
      MODEL_REQUIRED_SEND_ERROR,
    );
    mocks.botsRunOwnModels.mockResolvedValue(true);
    mocks.assertTeachingSendAllowed.mockRejectedValueOnce(new Error("teaching"));
    await expect(call("enqueue", { botId: "bot-1", text: "x" })).rejects.toThrow("teaching");
    expect(mocks.db.enqueueMessage).not.toHaveBeenCalled();
  });

  it("edits, removes and reorders as the caller, each signalled", async () => {
    const { call, deps } = setup();
    expect(await call("editQueued", { id: "q1", text: "New" })).toEqual({ id: "q1" });
    expect(mocks.db.editQueuedMessage).toHaveBeenCalledWith(deps.prisma, own("q1"), "New");
    expect(await call("removeQueued", { id: "q1" })).toEqual({ removed: true });
    expect(mocks.db.removeQueuedMessage).toHaveBeenCalledWith(deps.prisma, own("q1"));
    expect(await call("reorderQueued", { botId: "bot-1", ids: ["b", "a"] })).toEqual({
      reordered: true,
    });
    expect(mocks.db.reorderQueuedMessages).toHaveBeenCalledWith(
      deps.prisma,
      { ...chat, userId: "me" },
      ["b", "a"],
    );
    expect(deps.events.publishSpaceChange).toHaveBeenCalledTimes(3);
  });

  it("sends a queued message now, tells the chat, and wakes a turn it started", async () => {
    const { call, deps } = setup();
    mocks.db.sendQueuedMessageNow.mockResolvedValueOnce({ chat, seq: 9, runId: null });
    expect(await call("sendQueuedNow", { id: "q1" })).toEqual({ sent: true });
    expect(deps.events.notify).toHaveBeenCalledWith("thread-1", 9);
    expect(mocks.wakeRun).not.toHaveBeenCalled();
    mocks.db.sendQueuedMessageNow.mockResolvedValueOnce({ chat, seq: 10, runId: "run-3" });
    await call("sendQueuedNow", { id: "q1" });
    expect(mocks.wakeRun).toHaveBeenCalledWith(deps.jobs, "run-3");
  });
});

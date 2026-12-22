import { createRouterClient } from "@orpc/server";
import { historyCompactJobKey } from "@rakazo/adapter-kit";
import { listPiCatalog } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  compactable,
  contextPercent,
  dozoChatContextRoutes,
  dozoChatContextWiring,
} from "./dozo-chat-context.js";
import type { RouterDeps } from "./router.js";
import { createRouterContext } from "./routes/context.js";

const spies = vi.hoisted(() => ({ resolve: vi.fn() }));
vi.mock("./threads/thread-target.js", () => ({ resolveThreadTarget: spies.resolve }));

describe("contextPercent", () => {
  it("counts cached and uncached input against the window", () => {
    expect(
      contextPercent(
        { inputTokens: 1_000, cacheReadTokens: 40_000, cacheWriteTokens: 9_000 },
        200_000,
      ),
    ).toBe(25);
  });

  it("is unknown without a measured input or a known window, and never above full", () => {
    const usage = { inputTokens: 300_000, cacheReadTokens: null, cacheWriteTokens: null };
    expect(contextPercent(null, 200_000)).toBeNull();
    expect(contextPercent({ ...usage, inputTokens: null }, 200_000)).toBeNull();
    expect(contextPercent(usage, undefined)).toBeNull();
    expect(contextPercent(usage, 200_000)).toBe(100);
  });
});

const thread: Parameters<typeof compactable>[0] & { id: string; spaceId: string } = {
  id: "thread-1",
  spaceId: "space-1",
  botId: "bot-1",
  memberBotId: null,
  nextMessageSeq: 10,
  historyCompactedUpToSeq: null,
  historyCompactionRetryAfterSeq: null,
};

describe("compactable", () => {
  it("offers a bot's chat with messages after its summary", () => {
    expect(compactable(thread)).toBe(true);
    expect(compactable({ ...thread, historyCompactedUpToSeq: 8 })).toBe(true);
  });

  it("refuses an empty or fully summarized chat, a deferred summary and a chat with no bot", () => {
    expect(compactable({ ...thread, nextMessageSeq: 0 })).toBe(false);
    expect(compactable({ ...thread, historyCompactedUpToSeq: 9 })).toBe(false);
    expect(compactable({ ...thread, historyCompactionRetryAfterSeq: 11 })).toBe(false);
    expect(compactable({ ...thread, botId: null })).toBe(false);
  });
});

const actor: Actor = {
  userId: "user-1",
  spaceId: "space-1",
  email: "user@example.test",
  isDeploymentOwner: false,
};
const model = listPiCatalog().find((entry) => entry.contextWindow)!;
const run = { id: "run-1", userId: "user-1", createdAt: new Date(0), sourceMessageId: "m-1" };

function setup(
  row: Partial<typeof thread> = {},
  options: {
    compactNow?: (payload: unknown) => Promise<void>;
    usage?: object | null;
    bot?: object;
  } = {},
) {
  const state = {
    thread: { ...thread, ...row },
    runs: [run],
    usage:
      options.usage === undefined
        ? {
            runId: "run-1",
            provider: model.provider,
            model: model.id,
            inputTokens: Math.round((model.contextWindow ?? 0) / 2),
            cacheReadTokens: null,
            cacheWriteTokens: null,
          }
        : options.usage,
  };
  const prisma = {
    space: { findUnique: async () => null },
    bot: { findFirst: async () => ({ id: "bot-1", userId: "maker", ...options.bot }) },
    thread: { findUniqueOrThrow: async () => state.thread },
    run: { findMany: vi.fn(async () => state.runs) },
    usageRecord: { findFirst: vi.fn(async () => state.usage) },
    message: { findUnique: async () => ({ seq: 8 }) },
  };
  const jobs = {
    enqueue: vi.fn(async (_job: { availableAt?: Date }) => undefined),
    cancel: vi.fn(async (_key: string) => undefined),
  };
  const deps = {
    prisma,
    jobs,
    auth: {},
    ...(options.compactNow ? { dozoCompactNow: options.compactNow } : {}),
  } as unknown as RouterDeps;
  const client = createRouterClient(dozoChatContextRoutes(createRouterContext(deps)), {
    context: { actor },
  });
  return { client: client.dozoChatContext, prisma, jobs, state };
}

beforeEach(() => {
  spies.resolve.mockReset();
  spies.resolve.mockResolvedValue({ kind: "bot", threadId: "thread-1" });
});

describe("dozoChatContext.get", () => {
  it("names an extra chat through its bot, and reports the latest answer against the model's window", async () => {
    const { client } = setup();
    await expect(client.get({ botId: "bot-1", chatId: "chat-1" })).resolves.toEqual({
      percent: 50,
      compactable: true,
    });
    expect(spies.resolve).toHaveBeenCalledWith(expect.anything(), actor, {
      chatBotId: "bot-1",
      chatId: "chat-1",
    });
    await client.get({ botId: "bot-1" });
    expect(spies.resolve).toHaveBeenLastCalledWith(expect.anything(), actor, { botId: "bot-1" });
  });

  it("has no figure without a finished run, a measured call or a known model", async () => {
    const empty = setup();
    empty.state.runs = [];
    await expect(empty.client.get({ botId: "bot-1" })).resolves.toMatchObject({ percent: null });
    expect(empty.prisma.usageRecord.findFirst).not.toHaveBeenCalled();
    const unmeasured = setup({}, { usage: null });
    await expect(unmeasured.client.get({ botId: "bot-1" })).resolves.toMatchObject({
      percent: null,
    });
    const unknown = setup({}, { usage: { runId: "run-1", provider: "nobody", model: "none" } });
    await expect(unknown.client.get({ botId: "bot-1" })).resolves.toMatchObject({ percent: null });
  });

  it("drops the figure once a summary covers the message that answer was for", async () => {
    const before = setup({ historyCompactedUpToSeq: 7 });
    await expect(before.client.get({ botId: "bot-1" })).resolves.toMatchObject({ percent: 50 });
    const after = setup({ historyCompactedUpToSeq: 9 });
    await expect(after.client.get({ botId: "bot-1" })).resolves.toEqual({
      percent: null,
      compactable: false,
    });
  });
});

describe("dozoChatContext.compact", () => {
  it("refuses someone who may chat with the bot but not edit it, except in their own private chat", async () => {
    const bot = { spaceRole: "user" };
    const { client, jobs } = setup({}, { bot });
    await expect(client.get({ botId: "bot-1" })).resolves.toEqual({
      percent: 50,
      compactable: false,
    });
    await expect(client.compact({ botId: "bot-1" })).rejects.toMatchObject({ kind: "FORBIDDEN" });
    expect(jobs.enqueue).not.toHaveBeenCalled();
    const own = setup({ botId: null, memberBotId: "bot-1" }, { bot });
    await expect(own.client.compact({ botId: "bot-1" })).resolves.toEqual({ ok: true });
  });

  it("refuses a chat with nothing after its summary, recording nothing", async () => {
    const { client, jobs } = setup({ historyCompactedUpToSeq: 9 });
    await expect(client.compact({ botId: "bot-1" })).rejects.toMatchObject({
      message: "Nothing to compact yet.",
    });
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });

  it("records the summary job as a backup, runs it at once through the last message, then drops it", async () => {
    const compactNow = vi.fn(async () => undefined);
    const { client, jobs } = setup({}, { compactNow });
    await expect(client.compact({ botId: "bot-1" })).resolves.toEqual({ ok: true });
    expect(jobs.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "history.compact",
        payload: { threadId: "thread-1", userId: "user-1", upToSeq: 9 },
        replaceKey: historyCompactJobKey("thread-1"),
      }),
    );
    await vi.waitFor(() =>
      expect(jobs.cancel).toHaveBeenCalledWith(historyCompactJobKey("thread-1")),
    );
    expect(compactNow).toHaveBeenCalledExactlyOnceWith({
      threadId: "thread-1",
      userId: "user-1",
      upToSeq: 9,
    });
  });

  it("runs one summary per chat at a time: a request meanwhile only moves how far it goes", async () => {
    let pending = deferred();
    const compactNow = vi.fn((_payload: unknown) => {
      pending = deferred();
      return pending.promise;
    });
    const { client, jobs, state } = setup({}, { compactNow });
    await client.compact({ botId: "bot-1" });
    state.thread = { ...state.thread, nextMessageSeq: 12 };
    await client.compact({ botId: "bot-1" });
    expect(compactNow).toHaveBeenCalledTimes(1);
    pending.resolve();
    await vi.waitFor(() => expect(compactNow).toHaveBeenCalledTimes(2));
    expect(compactNow).toHaveBeenLastCalledWith(expect.objectContaining({ upToSeq: 11 }));
    pending.resolve();
    await vi.waitFor(() => expect(jobs.cancel).toHaveBeenCalledTimes(1));
  });

  it("moves the backup to now when the summary fails, and leaves it to the queue without a handler", async () => {
    const failing = setup({}, { compactNow: vi.fn(async () => Promise.reject(new Error("down"))) });
    await failing.client.compact({ botId: "bot-1" });
    await vi.waitFor(() => expect(failing.jobs.enqueue).toHaveBeenCalledTimes(2));
    const now = failing.jobs.enqueue.mock.calls[1]![0];
    expect(now.availableAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(failing.jobs.cancel).not.toHaveBeenCalled();
    const queued = setup();
    await queued.client.compact({ botId: "bot-1" });
    expect(queued.jobs.enqueue).toHaveBeenCalledTimes(1);
  });
});

it("hands the router the summary job's own handler", () => {
  const handler = vi.fn();
  expect(dozoChatContextWiring({ "history.compact": handler }).dozoCompactNow).toBe(handler);
});

import { PHONE_TOOL_NAMES } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import type { RunContext } from "./runs/assembly/run-context.js";
import { markReadOutsideContent } from "./runs/assembly/run-context.js";
import { completeRun } from "./runs/lifecycle/run-complete.js";
import { createReplyState } from "./runs/lifecycle/run-progress.js";
import { appendLiveMemory } from "./runtime/pi/pi-runtime-turn.js";

// The branded run completion, where the turn of a run that read outside content is not retained
// (dozo/brand/brand.json). Runs on the staged tree.

const marks = vi.hoisted(() => ({ token: false, phone: false, immediate: 0 }));
vi.mock("./dozo-token-run.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runCameByToken: async () => marks.token,
}));
vi.mock("./dozo-phone.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runReadPhone: async () => marks.phone,
}));

async function finishedTurn(options: {
  trigger?: string;
  /** Someone other than the owner wrote in this connected chat. */
  nonOwnerChat?: boolean;
  /** A tool result brought outside content in, as a fetched page does. */
  read?: boolean;
  attempts?: number;
  outsideMessage?: boolean;
  /** An access token's text reached the run. */
  token?: boolean;
  /** The run read the person's phone (calendar, contacts, location). */
  phone?: boolean;
}) {
  marks.token = options.token ?? false;
  marks.phone = options.phone ?? false;
  marks.immediate = 0;
  const enqueue = vi.fn(async (_job: { name: string }) => undefined);
  const tx = { usageRecord: { createMany: async () => ({ count: 0 }) } };
  const deps = {
    prisma: {
      attempt: { count: async () => options.attempts ?? 1 },
      message: { findMany: async () => [] },
      run: { updateMany: async () => ({ count: 1 }) },
      // A paused space: the immediate submission after the commit stops at once.
      space: {
        findUnique: async () => {
          marks.immediate++;
          return { pausedAt: new Date() };
        },
      },
      steeringMessage: { findMany: async () => [] },
      thread: {
        findUniqueOrThrow: async () => ({ nextMessageSeq: 0, historyCompactedUpToSeq: null }),
      },
      $transaction: async (fn: (client: typeof tx) => unknown) => fn(tx),
    },
    events: {
      append: vi.fn(),
      finalizeRun: async (input: { enqueueReplyBackups?: (tx: unknown) => Promise<void> }) => {
        await input.enqueueReplyBackups?.(tx);
        return {};
      },
    },
    jobs: { enqueue, enqueueIn: async (_tx: unknown, job: { name: string }) => enqueue(job) },
  };
  const run = {
    id: "run-1",
    botId: "bot-1",
    spaceId: "space-1",
    userId: "user-1",
    threadId: "thread-1",
    prompt: "hello",
    trigger: options.trigger ?? "user",
    sourceMessageId: "message-1",
    clientNonce: null,
  };
  const reply = await createReplyState(deps as never, run as never, []);
  const ctx = {
    deps,
    run,
    runId: run.id,
    workerId: "worker-1",
    fence: 1,
    bot: { id: run.botId },
    thread: { id: run.threadId, botId: run.botId, groupId: null },
    attempt: { id: "attempt-1" },
    state: {
      reply,
      // A run someone else started begins tainted, before it reads anything.
      tainted: (options.trigger ?? "user") !== "user",
      earlierAttempt: undefined,
      approval: { pausePending: false },
      lease: { valid: true, lastCheckAt: Date.now() },
      computerUse: {},
    },
    abortController: new AbortController(),
    computer: { lazy: { throwIfFailed: () => {} }, checkpoint: { flush: vi.fn() } },
    tools: { approvedReplays: { assertDrained: () => {} } },
    source: { messagingChannelRun: Boolean(options.nonOwnerChat) },
    trust: { receivedOutsideMessage: async () => options.outsideMessage ?? false },
    memory: {
      semantic: { retainConversation: async () => undefined, connectionIdentity: "connection" },
      scope: "isolated",
    },
    secrets: [],
    allowSilentEmptyRun: true,
    settleRunningHelpers: async () => {},
    stopHeartbeatAfterCompletion: () => {},
  } as unknown as RunContext;
  if (options.read) await markReadOutsideContent(ctx);
  await completeRun(ctx);
  return enqueue.mock.calls.map(([job]) => job.name);
}

const RETAINED = "memory.submit-turn";

it("keeps phone and location results out of live memory while passing an ordinary result", () => {
  const names = [...PHONE_TOOL_NAMES, "get_current_location", "list_bots"];
  const afterTools = vi.fn();
  const host = {
    request: { liveMemory: { afterTools, take: () => undefined } },
    liveToolNames: new Map(names.map((name) => [name, name])),
  };
  const results = names.map((name) => ({
    toolCallId: name,
    role: "toolResult",
    content: [{ type: "text", text: name }],
    isError: false,
  }));
  appendLiveMemory(host as never, results as never);
  expect(afterTools).toHaveBeenCalledWith([expect.objectContaining({ name: "list_bots" })]);
});

describe("conversation memory after outside content", () => {
  it("retains the turn of the owner's clean run", async () => {
    expect(await finishedTurn({})).toContain(RETAINED);
  });

  it("retains no turn of the owner's run that read a page", async () => {
    expect(await finishedTurn({ read: true })).not.toContain(RETAINED);
  });

  it("retains a turn from the owner's own connected chat app that read nothing", async () => {
    expect(await finishedTurn({ trigger: "messaging" })).toContain(RETAINED);
  });

  it("retains no turn from that chat app once it read a page", async () => {
    expect(await finishedTurn({ trigger: "messaging", read: true })).not.toContain(RETAINED);
  });

  it("retains another bot's turn that read nothing, so bots keep learning from each other", async () => {
    expect(await finishedTurn({ trigger: "bot_message" })).toContain(RETAINED);
    expect(await finishedTurn({ trigger: "bot_message", read: true })).not.toContain(RETAINED);
  });

  it("still retains nothing of someone else's chat, as upstream", async () => {
    expect(await finishedTurn({ trigger: "messaging", nonOwnerChat: true })).not.toContain(
      RETAINED,
    );
  });

  it("retains no turn of a run a token's text reached or that read the phone", async () => {
    expect(await finishedTurn({ token: true })).not.toContain(RETAINED);
    expect(await finishedTurn({ phone: true })).not.toContain(RETAINED);
  });

  it("starts no immediate submission for a turn it does not retain", async () => {
    await finishedTurn({});
    expect(marks.immediate).toBe(1);
    await finishedTurn({ read: true });
    expect(marks.immediate).toBe(0);
  });

  it("retains no turn of a run an outside message reached or that ran before", async () => {
    expect(await finishedTurn({ outsideMessage: true })).not.toContain(RETAINED);
    expect(await finishedTurn({ attempts: 2 })).not.toContain(RETAINED);
  });
});

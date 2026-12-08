import { beforeEach, describe, expect, it, vi } from "vitest";
import { readQueue } from "./dozo-queue-read.js";
import { READ_QUEUE_TOOL, readQueueTool } from "./dozo-queue-read.tool-definition.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ToolCall } from "./runs/tools/run-tool-gate.js";

const listQueuedMessages = vi.hoisted(() => vi.fn());
vi.mock("@rakazo/db", () => ({ listQueuedMessages }));

const context = (messagingChannelRun: boolean) =>
  ({
    deps: { prisma: { fake: true } },
    run: { threadId: "thread-1", userId: "me" },
    bot: { id: "bot-1" },
    source: { messagingChannelRun },
  }) as unknown as RunContext;
const call = () => ({ args: {}, finish: vi.fn((result: unknown) => result) }) as unknown as ToolCall;

describe("read_queue", () => {
  beforeEach(() => listQueuedMessages.mockReset());

  it("is a read tool with no input", () => {
    expect(readQueueTool.name).toBe(READ_QUEUE_TOOL);
    expect(readQueueTool.inputSchema).toEqual({ type: "object", properties: {} });
  });

  it("reads the run's person's queued messages in the chat, in order", async () => {
    listQueuedMessages.mockResolvedValue([
      { id: "a", text: "First" },
      { id: "b", text: "Second" },
    ]);
    const ctx = context(false);
    expect(await readQueue(ctx, call())).toEqual({ queued: ["First", "Second"] });
    expect(listQueuedMessages).toHaveBeenCalledWith(ctx.deps.prisma, {
      threadId: "thread-1",
      botId: "bot-1",
      userId: "me",
    });
  });

  it("reads nothing in a connected chat's run, where others read the replies", async () => {
    expect(await readQueue(context(true), call())).toEqual({ error: expect.any(String) });
    expect(listQueuedMessages).not.toHaveBeenCalled();
  });
});

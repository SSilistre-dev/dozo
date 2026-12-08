import { beforeEach, describe, expect, it, vi } from "vitest";
import { readQueue } from "./dozo-queue-read.js";
import { READ_QUEUE_TOOL, readQueueTool } from "./dozo-queue-read.tool-definition.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ToolCall } from "./runs/tools/run-tool-gate.js";

const row = (id: string, text: string) => ({
  id,
  spaceId: "space-1",
  threadId: "thread-1",
  botId: "bot-1",
  userId: "me",
  text,
});
const $queryRaw = vi.fn();

const context = (messagingChannelRun: boolean) =>
  ({
    deps: { prisma: { $queryRaw } },
    run: { threadId: "thread-1", userId: "me" },
    bot: { id: "bot-1" },
    source: { messagingChannelRun },
  }) as unknown as RunContext;
const call = () => ({ args: {}, finish: vi.fn((result: unknown) => result) }) as unknown as ToolCall;

describe("read_queue", () => {
  beforeEach(() => $queryRaw.mockReset());

  it("is a read tool with no input", () => {
    expect(readQueueTool.name).toBe(READ_QUEUE_TOOL);
    expect(readQueueTool.inputSchema).toEqual({ type: "object", properties: {} });
  });

  it("reads the run's person's queued messages in the chat, in order", async () => {
    $queryRaw.mockResolvedValue([row("a", "First"), row("b", "Second")]);
    expect(await readQueue(context(false), call())).toEqual({ queued: ["First", "Second"] });
    expect($queryRaw.mock.calls[0]!.slice(1)).toEqual(["thread-1", "bot-1", "me"]);
  });

  it("reads nothing in a connected chat's run, where others read the replies", async () => {
    expect(await readQueue(context(true), call())).toEqual({ error: expect.any(String) });
    expect($queryRaw).not.toHaveBeenCalled();
  });
});

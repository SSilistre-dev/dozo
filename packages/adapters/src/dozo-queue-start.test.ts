import { RetryJobLaterError } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { createPendingSteeringRun } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import {
  dozoQueueStartJob,
  dozoStartQueued,
  dozoStartQueuedInThread,
  queueStartJob,
} from "./dozo-queue-start.js";

const chat = { spaceId: "space-1", threadId: "thread-1", botId: "bot-1" };
const key = "dozo.queue-start:thread-1:bot-1";

function setup(started: { runId: string | null; seq: number | null; left: number }) {
  const deps = {
    prisma: {} as PrismaClient,
    jobs: { enqueue: vi.fn(async () => {}), cancel: vi.fn(async () => {}) },
    events: { notify: vi.fn(async () => {}), publishSpaceChange: vi.fn(async () => {}) },
  };
  const startMessage = vi.fn(async () => started);
  return { deps, startMessage };
}

describe("starting a chat's queued messages", () => {
  it("keys the backup job by the chat and waits before it fires", () => {
    expect(queueStartJob(chat, 1_000)).toEqual({
      name: "dozo.queue-start",
      payload: chat,
      replaceKey: key,
      availableAt: new Date(1_000 + 2 * 60_000),
    });
  });

  it("sends the next message, tells the chat, wakes its turn and keeps the backup behind it", async () => {
    const { deps, startMessage } = setup({ runId: "run-2", seq: 7, left: 1 });
    await dozoStartQueued(deps, chat, startMessage);
    expect(startMessage).toHaveBeenCalledWith(deps.prisma, chat, createPendingSteeringRun);
    expect(deps.events.notify).toHaveBeenCalledWith("thread-1", 7);
    expect(deps.events.publishSpaceChange).toHaveBeenCalledWith("space-1", "runs");
    expect(deps.jobs.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ name: "run.continue" }),
    );
    expect(deps.jobs.enqueue).toHaveBeenCalledWith(expect.objectContaining({ replaceKey: key }));
    expect(deps.jobs.cancel).not.toHaveBeenCalled();
  });

  it("drops the backup once nothing waits, and leaves it while the chat is busy", async () => {
    const empty = setup({ runId: "run-3", seq: 8, left: 0 });
    await dozoStartQueued(empty.deps, chat, empty.startMessage);
    expect(empty.deps.jobs.cancel).toHaveBeenCalledWith(key);

    const busy = setup({ runId: null, seq: null, left: 2 });
    await dozoStartQueued(busy.deps, chat, busy.startMessage);
    expect(busy.deps.events.notify).not.toHaveBeenCalled();
    expect(busy.deps.jobs.enqueue).not.toHaveBeenCalled();
    expect(busy.deps.jobs.cancel).not.toHaveBeenCalled();

    const idle = setup({ runId: null, seq: null, left: 0 });
    await dozoStartQueued(idle.deps, chat, idle.startMessage);
    expect(idle.deps.jobs.enqueue).not.toHaveBeenCalled();
    expect(idle.deps.jobs.cancel).not.toHaveBeenCalled();
  });

  it("never fails the turn that ended", async () => {
    const { deps } = setup({ runId: null, seq: null, left: 0 });
    const failing = vi.fn(async () => {
      throw new Error("database down");
    });
    await expect(dozoStartQueued(deps, chat, failing)).resolves.toBeUndefined();
  });

  it("after a Stop, starts each chat of the thread with messages queued, with no events or cancel", async () => {
    const other = { ...chat, botId: "bot-2" };
    const { deps, startMessage } = setup({ runId: "run-5", seq: 3, left: 0 });
    const quiet = {
      jobs: { enqueue: deps.jobs.enqueue },
      prisma: { $queryRaw: vi.fn(async () => [chat, other]) } as unknown as PrismaClient,
    };
    await dozoStartQueuedInThread(quiet, "thread-1", startMessage);
    expect(startMessage).toHaveBeenNthCalledWith(1, quiet.prisma, chat, createPendingSteeringRun);
    expect(startMessage).toHaveBeenNthCalledWith(2, quiet.prisma, other, createPendingSteeringRun);
    expect(quiet.prisma.$queryRaw).toHaveBeenCalledWith(expect.anything(), "thread-1");
    expect(deps.jobs.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ name: "run.continue" }),
    );
  });

  it("as the backup job, waits again without using an attempt while messages wait", async () => {
    const busy = setup({ runId: null, seq: null, left: 1 });
    const error = await dozoQueueStartJob(busy.deps, busy.startMessage)(chat).catch((e) => e);
    expect(error).toBeInstanceOf(RetryJobLaterError);
    expect(error).toMatchObject({ delayMs: 2 * 60_000, held: true });

    const done = setup({ runId: "run-4", seq: 9, left: 0 });
    await expect(dozoQueueStartJob(done.deps, done.startMessage)(chat)).resolves.toBeUndefined();
    expect(done.deps.events.notify).toHaveBeenCalledWith("thread-1", 9);
  });
});

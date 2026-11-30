import { ModelAccountError, TransientModelError } from "@rakazo/adapter-kit";
import { ACCOUNT_WAIT_FIRST_MS, ACCOUNT_WAIT_MARGIN_MS } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import { holdRequest, noteAccountOut, noteCallEnd } from "./dozo-account-outs.js";
import { waitForAccount } from "./dozo-account-wait.js";

const now = new Date(Date.UTC(2026, 10, 20, 12));
const HOUR = 60 * 60_000;
const spent = new ModelAccountError("Your model provider's usage limit was reached.");

type Earlier = { since: Date; opensAt: Date };

/** A run this process holds, its database (one transaction at a time) and what its turn learned. */
function held(options: { trigger?: string; earlier?: Earlier; leaseGone?: boolean } = {}) {
  const written: unknown[][] = [];
  const updates: unknown[] = [];
  const tx = {
    $queryRaw: vi.fn(async () => (options.earlier ? [options.earlier] : [])),
    $executeRaw: vi.fn(async (...args: unknown[]) => {
      written.push(args);
      return 1;
    }),
    steeringMessage: { findFirst: vi.fn(async () => null) },
    run: {
      updateMany: vi.fn(async (args: unknown) => {
        updates.push(args);
        return { count: options.leaseGone ? 0 : 1 };
      }),
    },
  };
  const hold = {
    deps: {
      prisma: { $transaction: vi.fn(async (work: (client: typeof tx) => unknown) => work(tx)) },
      jobs: { enqueue: vi.fn(async () => undefined) },
      events: { publishSpaceChange: vi.fn(async () => undefined) },
    },
    run: {
      trigger: options.trigger ?? "user",
      spaceId: "space-1",
      userId: "user-1",
      threadId: "thread-1",
    },
    runId: "run-1",
    workerId: "worker-1",
    fence: 3,
  };
  const ctx = {
    computer: {
      lazy: { throwIfFailed: vi.fn() },
      checkpoint: { flush: vi.fn(async () => undefined) },
    },
    state: { terminalCheckpointComplete: false },
  };
  const request = {} as never;
  holdRequest(hold, request);
  return {
    hold: hold as never,
    ctx: ctx as never,
    /** A model call that failed this way, and the one the turn ended on so far. */
    out: (reason: "exhausted" | "rejected" | "other", resetsAt?: number) => {
      noteAccountOut(request, reason, resetsAt);
      noteCallEnd(request, reason);
    },
    /** How the turn's last model call ended, when that failure went to no backup. */
    ended: (reason: "exhausted" | "other") => noteCallEnd(request, reason),
    deps: hold.deps,
    computer: ctx.computer,
    updates,
    written,
  };
}

const wakeAtOf = (updates: unknown[]) =>
  (updates[0] as { data: { wakeAt: Date } } | undefined)?.data.wakeAt;

describe("a run every account of which ran out", () => {
  it("is queued until a minute after the first reset instead of failing, and wakes then", async () => {
    const run = held();
    run.out("exhausted", now.getTime() + 5 * HOUR);
    run.out("exhausted", now.getTime() + 2 * HOUR);
    expect(await waitForAccount(run.hold, run.ctx, spent, now)).toBe(true);
    const wakeAt = new Date(now.getTime() + 2 * HOUR + ACCOUNT_WAIT_MARGIN_MS);
    expect(run.updates).toEqual([
      {
        where: { id: "run-1", status: "running", leaseOwner: "worker-1", leaseFence: 3 },
        data: { status: "queued", error: null, leaseOwner: null, leaseExpiresAt: null, wakeAt },
      },
    ]);
    expect(run.deps.jobs.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "run.continue",
        payload: { runId: "run-1" },
        availableAt: wakeAt,
      }),
    );
    expect(run.computer.checkpoint.flush).toHaveBeenCalledOnce();
    expect(run.deps.events.publishSpaceChange).toHaveBeenCalledWith("space-1", "runs");
  });

  it("waits a quarter of an hour when no reset was named, and longer after waking on time", async () => {
    const first = held();
    first.out("exhausted");
    expect(await waitForAccount(first.hold, first.ctx, new TransientModelError("429"), now)).toBe(
      true,
    );
    expect(wakeAtOf(first.updates)).toEqual(new Date(now.getTime() + ACCOUNT_WAIT_FIRST_MS));

    const since = new Date(now.getTime() - HOUR);
    const again = held({ earlier: { since, opensAt: now } });
    again.out("exhausted");
    expect(await waitForAccount(again.hold, again.ctx, spent, now)).toBe(true);
    expect(wakeAtOf(again.updates)).toEqual(new Date(now.getTime() + HOUR));
  });

  it("starts a new wait after one cut short by a new message", async () => {
    const run = held({
      earlier: {
        since: new Date(now.getTime() - 3 * HOUR),
        opensAt: new Date(now.getTime() + HOUR),
      },
    });
    run.out("exhausted");
    expect(await waitForAccount(run.hold, run.ctx, spent, now)).toBe(true);
    expect(wakeAtOf(run.updates)).toEqual(new Date(now.getTime() + ACCOUNT_WAIT_FIRST_MS));
  });

  it("fails as before past seven days of waiting", async () => {
    const run = held({
      earlier: { since: new Date(now.getTime() - 7 * 24 * HOUR), opensAt: now },
    });
    run.out("exhausted");
    expect(await waitForAccount(run.hold, run.ctx, spent, now)).toBe(false);
    expect(run.updates).toEqual([]);
    expect(run.deps.jobs.enqueue).not.toHaveBeenCalled();
  });

  it("fails as before once another process holds the run", async () => {
    const run = held({ leaseGone: true });
    run.out("exhausted");
    expect(await waitForAccount(run.hold, run.ctx, spent, now)).toBe(false);
    expect(run.written).toEqual([]);
    expect(run.deps.jobs.enqueue).not.toHaveBeenCalled();
  });
});

describe("a run that fails as before", () => {
  it("leaves a routine's run to its own backoff, and a helper's or another bot's to its caller", async () => {
    for (const trigger of ["routine", "helper", "bot_message"]) {
      const run = held({ trigger });
      run.out("exhausted");
      expect(await waitForAccount(run.hold, run.ctx, spent, now)).toBe(false);
      expect(run.deps.prisma.$transaction).not.toHaveBeenCalled();
    }
  });

  it("does not wait without an account that ran out of its usage", async () => {
    const refused = held();
    refused.out("rejected");
    expect(await waitForAccount(refused.hold, refused.ctx, spent, now)).toBe(false);
    const nothing = held();
    expect(await waitForAccount(nothing.hold, nothing.ctx, spent, now)).toBe(false);
  });

  it("shows the failure that ended the run when it was not a usage limit", async () => {
    for (const last of ["other", "rejected"] as const) {
      const run = held();
      run.out("exhausted", now.getTime() + HOUR);
      run.out(last);
      expect(await waitForAccount(run.hold, run.ctx, spent, now)).toBe(false);
      expect(run.deps.prisma.$transaction).not.toHaveBeenCalled();
    }
  });

  it("waits on the limit the turn's last call ended on, though it went to no backup", async () => {
    const run = held();
    run.ended("exhausted");
    expect(await waitForAccount(run.hold, run.ctx, spent, now)).toBe(true);
    expect(wakeAtOf(run.updates)).toEqual(new Date(now.getTime() + ACCOUNT_WAIT_FIRST_MS));
  });

  it("shows the failure the turn's last call ended on, though it went to no backup", async () => {
    const run = held();
    run.out("exhausted", now.getTime() + HOUR);
    // An empty reply after the limit, which never moved the call on.
    run.ended("other");
    expect(await waitForAccount(run.hold, run.ctx, spent, now)).toBe(false);
    expect(run.deps.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("does not wait on an error that is not the model's, or a computer that failed", async () => {
    const other = held();
    other.out("exhausted");
    expect(await waitForAccount(other.hold, other.ctx, new Error("tool crashed"), now)).toBe(false);
    const computer = held();
    computer.out("exhausted");
    computer.computer.lazy.throwIfFailed.mockImplementation(() => {
      throw new Error("computer failed");
    });
    expect(await waitForAccount(computer.hold, computer.ctx, spent, now)).toBe(false);
  });
});

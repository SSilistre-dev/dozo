import { randomUUID } from "node:crypto";
import { ModelAccountError } from "@rakazo/adapter-kit";
import { ACCOUNT_WAIT_FIRST_MS, ACCOUNT_WAIT_MARGIN_MS } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, createDb, endAccountWaits, readAccountWaits } from "@rakazo/db";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { holdRequest, noteAccountOut, noteCallEnd } from "./dozo-account-outs.js";
import { waitForAccount } from "./dozo-account-wait.js";
import { CHAT_WAIT_MS } from "./runs/lifecycle/chat-wait.js";
import { claimRun } from "./runs/lifecycle/run-lifecycle.js";

// Runs on the branded tree only, against a migrated database, in each of the gate's database time
// zones; the fork's unit gate has no database and skips it. Two clients stand for two processes of
// the server (API or worker), each with its own connection pool.

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

const HOUR = 60 * 60_000;
const spent = new ModelAccountError("Your model provider's usage limit was reached.");

describePostgres("a run waiting for an account (PostgreSQL)", () => {
  let one: ReturnType<typeof createDb>;
  let two: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let other: PrismaClient;
  const users: string[] = [];

  beforeAll(() => {
    one = createDb(process.env.DATABASE_URL!);
    two = createDb(process.env.DATABASE_URL!);
    system = asSystem(one.prisma);
    other = asSystem(two.prisma);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  afterAll(async () => {
    if (!system) return;
    await system.organization.deleteMany({ where: { id: { in: users } } });
    await system.user.deleteMany({ where: { id: { in: users } } });
    for (const db of [one, two]) {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  /** A person's chat with a bot and one run of it, working in this process under `fence`. */
  async function working(fence = 2) {
    const id = `account-wait-${randomUUID()}`;
    users.push(id);
    const createdAt = new Date();
    await system.user.create({
      data: { id, name: "Ada", email: `${id}@example.test`, emailVerified: true },
    });
    await system.organization.create({ data: { id, name: "P", slug: id, createdAt } });
    await system.space.create({ data: { id, organizationId: id, name: "Home" } });
    const bot = await system.bot.create({
      data: { spaceId: id, userId: id, name: "Chef", color: "slate" },
    });
    const thread = await system.thread.create({ data: { spaceId: id, userId: id, botId: bot.id } });
    const task = await system.task.create({
      data: {
        spaceId: id,
        botId: bot.id,
        threadId: thread.id,
        userId: id,
        prompt: "Hi",
        status: "running",
      },
    });
    const run = await system.run.create({
      data: {
        spaceId: id,
        botId: bot.id,
        threadId: thread.id,
        taskId: task.id,
        userId: id,
        status: "running",
        trigger: "user",
        leaseOwner: "worker-1",
        leaseFence: fence,
        startedAt: createdAt,
      },
    });
    return { userId: id, spaceId: id, botId: bot.id, threadId: thread.id, run };
  }

  function hold(
    prisma: PrismaClient,
    run: { id: string; spaceId: string; userId: string },
    fence: number,
    workerId = "worker-1",
  ) {
    const jobs = { enqueue: vi.fn(async () => undefined) };
    const value = {
      deps: { prisma, jobs, events: { publishSpaceChange: vi.fn(async () => undefined) } },
      run: { ...run, trigger: "user" },
      runId: run.id,
      workerId,
      fence,
    };
    const request = {} as never;
    holdRequest(value, request);
    return {
      value: value as never,
      jobs,
      out: (resetsAt?: number) => {
        noteAccountOut(request, "exhausted", resetsAt);
        noteCallEnd(request, "exhausted");
      },
    };
  }

  const ctx = {
    computer: {
      lazy: { throwIfFailed: () => undefined },
      checkpoint: { flush: async () => undefined },
    },
    state: { terminalCheckpointComplete: true },
  } as never;

  it("queues the run until the account opens, wakes it once across two processes, and waits longer next time", async () => {
    const home = await working();
    const now = new Date(Date.now() - 1_000);
    const held = hold(system, home.run, 2);
    held.out(now.getTime() + 2 * HOUR);
    expect(await waitForAccount(held.value, ctx, spent, now)).toBe(true);

    const opensAt = new Date(now.getTime() + 2 * HOUR + ACCOUNT_WAIT_MARGIN_MS);
    const queued = await system.run.findUniqueOrThrow({ where: { id: home.run.id } });
    expect(queued).toMatchObject({ status: "queued", leaseOwner: null, wakeAt: opensAt });
    expect(held.jobs.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ availableAt: opensAt }),
    );
    expect(await readAccountWaits(system, [home.run.id], now)).toEqual(
      new Map([[home.run.id, opensAt]]),
    );

    // Before its time no process may start it.
    expect(await claimRun({ prisma: system } as never, queued, "worker-2")).toBeUndefined();

    // At its time two processes try at once, and one starts it.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(opensAt.getTime() + 1_000));
    const claims = await Promise.all([
      claimRun({ prisma: system } as never, queued, "worker-2"),
      claimRun({ prisma: other } as never, queued, "worker-3"),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const claimed = await system.run.findUniqueOrThrow({ where: { id: home.run.id } });
    expect(claimed).toMatchObject({ status: "running", wakeAt: null });

    // Still out with no reset named: the wait goes on from when it began, so it grows.
    const later = new Date(opensAt.getTime() + 1_000);
    const again = hold(system, home.run, claimed.leaseFence, claimed.leaseOwner ?? "");
    again.out();
    expect(await waitForAccount(again.value, ctx, spent, later)).toBe(true);
    const grown = await system.run.findUniqueOrThrow({ where: { id: home.run.id } });
    expect(grown.wakeAt).toEqual(new Date(later.getTime() + (later.getTime() - now.getTime())));
  });

  it("starts at once the runs of a person who changed their model", async () => {
    const home = await working();
    const now = new Date();
    const held = hold(system, home.run, 2);
    held.out();
    expect(await waitForAccount(held.value, ctx, spent, now)).toBe(true);
    expect((await system.run.findUniqueOrThrow({ where: { id: home.run.id } })).wakeAt).toEqual(
      new Date(now.getTime() + ACCOUNT_WAIT_FIRST_MS),
    );
    const moved = new Date(now.getTime() + 1_000);
    expect(await endAccountWaits(system, home.userId, moved)).toEqual([
      { id: home.run.id, spaceId: home.spaceId },
    ]);
    expect((await system.run.findUniqueOrThrow({ where: { id: home.run.id } })).wakeAt).toEqual(
      moved,
    );
    expect(await readAccountWaits(system, [home.run.id], moved)).toEqual(new Map());
    expect(await endAccountWaits(system, home.userId, moved)).toEqual([]);
  });

  it("queues a run once when two processes that both think they hold it give up on it together", async () => {
    const home = await working();
    const now = new Date();
    const first = hold(system, home.run, 2);
    const second = hold(other, home.run, 2);
    first.out(now.getTime() + HOUR);
    second.out(now.getTime() + 3 * HOUR);
    const waited = await Promise.all([
      waitForAccount(first.value, ctx, spent, now),
      waitForAccount(second.value, ctx, spent, now),
    ]);
    expect(waited.filter(Boolean)).toHaveLength(1);
    expect(first.jobs.enqueue.mock.calls.length + second.jobs.enqueue.mock.calls.length).toBe(1);
  });

  it("does not queue a run a message was sent to while it worked: it fails as before", async () => {
    const home = await working();
    const message = await system.message.create({
      data: {
        threadId: home.threadId,
        seq: 1,
        role: "user",
        blocks: [{ kind: "text", text: "And?" }],
      },
    });
    await system.steeringMessage.create({
      data: { messageId: message.id, botId: home.botId, userId: home.userId, runId: home.run.id },
    });
    const held = hold(system, home.run, 2);
    held.out(Date.now() + HOUR);
    expect(await waitForAccount(held.value, ctx, spent, new Date())).toBe(false);
    expect((await system.run.findUniqueOrThrow({ where: { id: home.run.id } })).status).toBe(
      "running",
    );
    expect(held.jobs.enqueue).not.toHaveBeenCalled();
  });

  it("lets another bot's message in the chat start while the run waits for an account", async () => {
    const home = await working();
    const held = hold(system, home.run, 2);
    held.out(Date.now() + 3 * HOUR);
    expect(await waitForAccount(held.value, ctx, spent, new Date())).toBe(true);
    const task = await system.task.create({
      data: {
        spaceId: home.spaceId,
        botId: home.botId,
        threadId: home.threadId,
        userId: home.userId,
        prompt: "From another bot",
        status: "queued",
      },
    });
    const asked = await system.run.create({
      data: {
        spaceId: home.spaceId,
        botId: home.botId,
        threadId: home.threadId,
        taskId: task.id,
        userId: home.userId,
        status: "queued",
        trigger: "bot_message",
      },
    });
    expect(await claimRun({ prisma: system } as never, asked, "worker-2")).toBeDefined();
    expect(await system.run.findUniqueOrThrow({ where: { id: asked.id } })).toMatchObject({
      status: "running",
      leaseOwner: "worker-2",
    });
  });

  /** Another run of the bot in the chat, as a routine or another bot's message makes it. */
  async function another(
    home: Awaited<ReturnType<typeof working>>,
    data: {
      status: string;
      trigger: string;
      startedAt?: Date;
      wakeAt?: Date;
      leaseExpiresAt?: Date;
    },
  ) {
    const task = await system.task.create({
      data: {
        spaceId: home.spaceId,
        botId: home.botId,
        threadId: home.threadId,
        userId: home.userId,
        prompt: "Other work",
        status: data.status,
      },
    });
    return system.run.create({
      data: {
        spaceId: home.spaceId,
        botId: home.botId,
        threadId: home.threadId,
        taskId: task.id,
        userId: home.userId,
        ...data,
      },
    });
  }

  it("does not queue a run while the chat holds a message nobody has read, whoever sent it", async () => {
    const home = await working();
    const message = await system.message.create({
      data: {
        threadId: home.threadId,
        seq: 1,
        role: "user",
        blocks: [{ kind: "text", text: "Hi" }],
      },
    });
    // Held for no run yet: it waits for the run working in the chat to end.
    await system.steeringMessage.create({
      data: { messageId: message.id, botId: home.botId, userId: home.userId, runId: null },
    });
    const held = hold(system, home.run, 2);
    held.out(Date.now() + HOUR);
    expect(await waitForAccount(held.value, ctx, spent, new Date())).toBe(false);
    expect((await system.run.findUniqueOrThrow({ where: { id: home.run.id } })).status).toBe(
      "running",
    );
  });

  it("keeps a woken run from starting while another run works in its chat, and looks again later", async () => {
    const home = await working();
    const now = new Date(Date.now() - 1_000);
    const held = hold(system, home.run, 2);
    held.out(now.getTime() + HOUR);
    expect(await waitForAccount(held.value, ctx, spent, now)).toBe(true);
    // A routine that started in the chat while the run waited is still working.
    await another(home, {
      status: "running",
      trigger: "routine",
      startedAt: new Date(),
      leaseExpiresAt: new Date(now.getTime() + 3 * HOUR),
    });
    const queued = await system.run.findUniqueOrThrow({ where: { id: home.run.id } });
    // Nudged before its time, it neither starts nor moves.
    const jobs = { enqueue: vi.fn(async () => undefined) };
    expect(await claimRun({ prisma: system, jobs } as never, queued, "worker-2")).toBeUndefined();
    expect((await system.run.findUniqueOrThrow({ where: { id: home.run.id } })).wakeAt).toEqual(
      queued.wakeAt,
    );
    const due = new Date(now.getTime() + HOUR + ACCOUNT_WAIT_MARGIN_MS + 1_000);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(due);
    expect(await claimRun({ prisma: system, jobs } as never, queued, "worker-2")).toBeUndefined();
    const later = new Date(due.getTime() + CHAT_WAIT_MS);
    expect(await system.run.findUniqueOrThrow({ where: { id: home.run.id } })).toMatchObject({
      status: "queued",
      wakeAt: later,
    });
    expect(await readAccountWaits(system, [home.run.id], due)).toEqual(
      new Map([[home.run.id, later]]),
    );
    expect(jobs.enqueue).toHaveBeenCalledWith(expect.objectContaining({ availableAt: later }));
  });

  it("still holds the chat for a run that waits long for anything but an account", async () => {
    const home = await working();
    await system.run.update({
      where: { id: home.run.id },
      data: { status: "queued", leaseOwner: null, wakeAt: new Date(Date.now() + HOUR) },
    });
    const asked = await another(home, { status: "queued", trigger: "bot_message" });
    expect(await claimRun({ prisma: system } as never, asked, "worker-2")).toBeUndefined();
  });

  /** A run parked until an hour from now, and the moment it is due. */
  async function parked() {
    const home = await working();
    const now = new Date(Date.now() - 1_000);
    const held = hold(system, home.run, 2);
    held.out(now.getTime() + HOUR);
    expect(await waitForAccount(held.value, ctx, spent, now)).toBe(true);
    const due = new Date(now.getTime() + HOUR + ACCOUNT_WAIT_MARGIN_MS + 1_000);
    return { home, due };
  }
  const jobs = () => ({ enqueue: vi.fn(async () => undefined) });

  it("lets one of a woken run and another bot's message take the chat when both are claimed at once", async () => {
    const { home, due } = await parked();
    const asked = await another(home, { status: "queued", trigger: "bot_message" });
    const woken = await system.run.findUniqueOrThrow({ where: { id: home.run.id } });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(due);
    const claims = await Promise.all([
      claimRun({ prisma: system, jobs: jobs() } as never, woken, "worker-2"),
      claimRun({ prisma: other, jobs: jobs() } as never, asked, "worker-3"),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const working_ = await system.run.count({
      where: { threadId: home.threadId, status: { in: ["leased", "running"] } },
    });
    expect(working_).toBe(1);
  });

  it("does not wait for a run in its chat whose worker is gone", async () => {
    const { home, due } = await parked();
    await another(home, {
      status: "running",
      trigger: "routine",
      startedAt: new Date(),
      leaseExpiresAt: new Date(due.getTime() - HOUR),
    });
    const woken = await system.run.findUniqueOrThrow({ where: { id: home.run.id } });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(due);
    expect(
      await claimRun({ prisma: system, jobs: jobs() } as never, woken, "worker-2"),
    ).toBeDefined();
    expect(await system.run.findUniqueOrThrow({ where: { id: home.run.id } })).toMatchObject({
      status: "running",
      leaseOwner: "worker-2",
    });
  });

  it("past seven days never starts a woken run beside another, and then fails it as before", async () => {
    const { home, due } = await parked();
    await system.$executeRaw`
      UPDATE "dozo_run_account_waits"
      SET "since" = ${new Date(due.getTime() - 7 * 24 * HOUR + 60_000).toISOString()}::timestamptz
      WHERE "runId" = ${home.run.id}`;
    const routine = await another(home, {
      status: "running",
      trigger: "routine",
      startedAt: new Date(),
      leaseExpiresAt: new Date(due.getTime() + HOUR),
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(due);
    const woken = await system.run.findUniqueOrThrow({ where: { id: home.run.id } });
    expect(
      await claimRun({ prisma: system, jobs: jobs() } as never, woken, "worker-2"),
    ).toBeUndefined();
    // Once the routine is done the run starts alone, and still out of usage it fails as before.
    await system.run.update({ where: { id: routine.id }, data: { status: "completed" } });
    const later = new Date(due.getTime() + CHAT_WAIT_MS + 1_000);
    vi.setSystemTime(later);
    const again = await system.run.findUniqueOrThrow({ where: { id: home.run.id } });
    const claimed = await claimRun({ prisma: system, jobs: jobs() } as never, again, "worker-2");
    expect(claimed).toBeDefined();
    expect(await system.run.findUniqueOrThrow({ where: { id: home.run.id } })).toMatchObject({
      status: "running",
      leaseOwner: "worker-2",
    });
    const held = hold(system, home.run, claimed?.fence ?? 0, "worker-2");
    held.out();
    expect(await waitForAccount(held.value, ctx, spent, later)).toBe(false);
    expect((await system.run.findUniqueOrThrow({ where: { id: home.run.id } })).status).toBe(
      "running",
    );
  });
});

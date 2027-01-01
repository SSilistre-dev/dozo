import { randomUUID } from "node:crypto";
import type { BackgroundJob } from "@rakazo/adapter-kit";
import { COMPUTER_ALLOWANCE_USED_ERROR, DOZO_QUIET_DAYS } from "@rakazo/contracts";
import { MODEL_CREDITS_EXHAUSTED_ERROR } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  ChatMovedError,
  createDb,
  ensureMemberThread,
  IsolationError,
  lockRows,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dozoSendDailyDigest, saveDozoDailyDigest } from "./dozo-daily-digest.js";
import { DOZO_ROUTINE_CATCH_UP_MS, saveDozoQuietHours } from "./dozo-quiet-hours.js";
import { dozoRoutineChatNote } from "./dozo-routine-chat.js";
import { startRoutineRunNow } from "./dozo-routine-run-now.js";
import { dozoSendLimitGate } from "./dozo-send-limit.js";
import { dozoCreateSchedule } from "./dozo-wait.js";
import { routineBudgets } from "./routines/dozo-routine-funding.test-support.js";
import {
  pauseRoutineAfterRepeatedFailures,
  resumeCreditPausedRoutines,
} from "./routines/routine-failure-pause.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import { retryRoutineRun, wakeRoutine } from "./runs/assembly/run-routines.js";
import type { ExecutorDeps } from "./runs/executor/executor-deps.js";
import type { ScheduleToolDeps } from "./tools/schedule-tools.js";
import { createScheduleFromTool } from "./tools/schedule-tools.js";

// Runs on the branded tree only, against a migrated database (dozo/docker/postgres-tests.sh, in
// UTC and two other database time zones). The fork's unit gate has no database and skips it.
const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && url ? describe : describe.skip;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const WATCH = { kind: "http", url: "https://status.example.test/deploy" };

describePostgres("the chat a routine posts in (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const addresses: string[] = [];
  const people: Array<{ userId: string; spaceId: string }> = [];
  const enqueued: BackgroundJob[] = [];
  let deps: ExecutorDeps & ScheduleToolDeps;

  beforeAll(() => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    deps = {
      prisma: db.prisma,
      jobs: {
        enqueue: async (job: BackgroundJob) => {
          enqueued.push(job);
        },
        enqueueIn: async () => undefined,
        enqueueManyIn: async () => undefined,
        cancelIn: async () => undefined,
        cancel: async () => undefined,
        close: async () => undefined,
      },
      events: {
        append: async () => ({ seq: 1 }),
        notify: async () => undefined,
        publishSpaceChange: async () => undefined,
      },
    } as unknown as ExecutorDeps & ScheduleToolDeps;
  });

  afterAll(async () => {
    if (db) {
      await system.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
      for (const { userId, spaceId } of people) {
        await system.organization.deleteMany({ where: { id: spaceId } });
        await system.user.deleteMany({ where: { id: userId } });
      }
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  /** A person with a bot and its main chat; `extra` adds an extra chat of the bot. */
  async function owner(extra = true) {
    const address = `dozo-routine-chat-${randomUUID()}@example.test`;
    addresses.push(address);
    const made = await runAsSystem("routine chat fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
    people.push(made);
    const chat = extra ? await extraChat(made, "Garden") : null;
    return { ...made, mainId: made.threadId, chatId: chat };
  }

  async function extraChat(made: { spaceId: string; userId: string; botId: string }, name: string) {
    return system.$transaction(async (tx) => {
      const thread = await tx.thread.create({
        data: { spaceId: made.spaceId, userId: made.userId },
        select: { id: true },
      });
      await tx.$executeRaw`
        INSERT INTO dozo_bot_chats ("threadId", "botId", "spaceId", name)
        VALUES (${thread.id}, ${made.botId}, ${made.spaceId}, ${name})`;
      return thread.id;
    });
  }

  const archive = (chatId: string, archived: boolean) =>
    system.$executeRaw`
      UPDATE dozo_bot_chats
      SET "archivedAt" = CASE WHEN ${archived}::boolean THEN CURRENT_TIMESTAMP ELSE NULL END
      WHERE "threadId" = ${chatId}`;

  /** A recurring routine of the bot, posting in `threadId`, due `ago` before now. */
  async function routine(
    who: Awaited<ReturnType<typeof owner>>,
    threadId: string | null,
    ago = MINUTE,
    daily = false,
  ) {
    const dueAt = new Date(Math.floor((Date.now() - ago) / MINUTE) * MINUTE);
    // Daily at the minute it was due, so no later occurrence falls inside the catch-up window.
    const cron = daily ? `${dueAt.getUTCMinutes()} ${dueAt.getUTCHours()} * * *` : "* * * * *";
    const row = await system.routine.create({
      data: {
        spaceId: who.spaceId,
        botId: who.botId,
        userId: who.userId,
        threadId,
        name: "Digest",
        prompt: "Summarize",
        crons: [cron],
        timezone: "UTC",
        active: true,
        nextRunAt: dueAt,
      },
    });
    return { id: row.id, dueAt };
  }

  const wake = (id: string, at: Date) =>
    runAsSystem("routine wake", () => wakeRoutine(deps, id, at.toISOString()));
  const runsOf = (routineId: string) =>
    system.run.findMany({
      where: { routineId },
      select: { id: true, threadId: true, userId: true, status: true },
      orderBy: { createdAt: "asc" },
    });
  const notesIn = (threadId: string) =>
    system.message.findMany({
      where: { threadId, role: "system", clientNonce: { startsWith: "dozo-routine-chat:" } },
      select: { blocks: true, clientNonce: true },
    });

  async function makePrivate(who: Awaited<ReturnType<typeof owner>>) {
    const other = await owner(false);
    await system.member.create({
      data: {
        id: randomUUID(),
        organizationId: who.spaceId,
        userId: other.userId,
        role: "member",
        createdAt: new Date(),
      },
    });
    await system.bot.update({ where: { id: who.botId }, data: { conversationMode: "private" } });
    const theirs = await ensureMemberThread(system, { ...who, userId: other.userId });
    const mine = await ensureMemberThread(system, who);
    return { mine, theirs, otherUserId: other.userId, otherSpaceChat: other.mainId };
  }

  it.each([COMPUTER_ALLOWANCE_USED_ERROR, MODEL_CREDITS_EXHAUSTED_ERROR])(
    "waits for the right budget and posts both notices to the extra chat after %s",
    async (error) => {
      const who = await owner();
      const { spaceId, botId, userId } = who;
      const { id: routineId } = await routine(who, who.chatId);
      const identity = { spaceId, botId, userId, routineId, threadId: who.chatId! };
      const messages = (threadId: string) =>
        system.message.count({ where: { threadId, role: "bot" } });
      const main = await messages(who.mainId);
      const extra = await messages(who.chatId!);
      await system.run.create({
        data: { ...identity, prompt: "Summarize", trigger: "routine", status: "failed", error },
      });
      await pauseRoutineAfterRepeatedFailures({ ...deps, prisma: system }, identity);
      const resume = () => resumeCreditPausedRoutines(deps, spaceId);
      const { credit, hours } = await routineBudgets(system, spaceId, userId);
      expect(await messages(who.chatId!)).toBe(extra + 1);
      const computer = error === COMPUTER_ALLOWANCE_USED_ERROR;
      await (computer ? credit() : hours());
      expect(await resume()).toBe(0);
      await (computer ? hours() : credit());
      expect(await resume()).toBe(1);
      expect(await resume()).toBe(0);
      expect(await messages(who.chatId!)).toBe(extra + 2);
      const last = await system.message.findFirstOrThrow({
        where: { threadId: who.chatId!, role: "bot" },
        orderBy: { seq: "desc" },
        select: { blocks: true },
      });
      expect(JSON.stringify(last.blocks)).toContain(computer ? "computer hours" : "model credits");
      expect(await messages(who.mainId)).toBe(main);
    },
  );

  it.each([false, true])(
    "wakes only in the creator's member chat after going private (archived %s)",
    async (archived) => {
      const who = await owner();
      const { id, dueAt } = await routine(who, who.chatId);
      if (archived) await archive(who.chatId!, true);
      const { mine, theirs } = await makePrivate(who);
      await wake(id, dueAt);
      expect(await runsOf(id)).toEqual([
        expect.objectContaining({ threadId: mine, userId: who.userId }),
      ]);
      expect(await notesIn(mine)).toEqual([]);
      expect(
        await system.message.count({
          where: { threadId: { in: [who.mainId, who.chatId!, theirs] } },
        }),
      ).toBe(0);
      expect((await system.routine.findUniqueOrThrow({ where: { id } })).threadId).toBe(who.chatId);
    },
  );

  it("starts now in the creator's private chat and never gives another caller that run", async () => {
    const who = await owner();
    const { id } = await routine(who, who.chatId);
    const row = await system.routine.findUniqueOrThrow({ where: { id } });
    const { mine, otherUserId } = await makePrivate(who);
    const nonce = `routine-run:${who.userId}:${randomUUID()}`;
    const start = (userId: string) =>
      runAsTenant({ spaceId: who.spaceId, userId }, () =>
        startRoutineRunNow(deps, { routine: row, userId, nonce, callingRoutineId: null }),
      );
    await expect(start(otherUserId)).resolves.toEqual({ error: "Schedule not found." });
    const made = await start(who.userId);
    expect(made).toMatchObject({ threadId: mine });
    if ("error" in made) throw new Error(made.error);
    await system.run.update({ where: { id: made.id }, data: { status: "completed" } });
    await expect(start(otherUserId)).resolves.toEqual({ error: "Schedule not found." });
    await expect(
      runAsSystem("stale caller replay", () =>
        startRoutineRunNow(deps, {
          routine: row,
          userId: otherUserId,
          nonce,
          callingRoutineId: null,
        }),
      ),
    ).resolves.toEqual({ error: "Schedule not found." });
    expect(await runsOf(id)).toEqual([
      expect.objectContaining({ threadId: mine, userId: who.userId }),
    ]);
  });

  it("does not return or repeat a Run now call in a chat that became hidden", async () => {
    const who = await owner();
    const { id } = await routine(who, who.chatId);
    const row = await system.routine.findUniqueOrThrow({ where: { id } });
    const input = { routine: row, userId: who.userId, nonce: randomUUID(), callingRoutineId: null };
    const start = () => runAsTenant(who, () => startRoutineRunNow(deps, input));
    const made = await start();
    if ("error" in made) throw new Error(made.error);
    expect(made.threadId).toBe(who.chatId);
    await system.run.update({ where: { id: made.id }, data: { status: "completed" } });
    await makePrivate(who);
    await expect(start()).rejects.toBeInstanceOf(ChatMovedError);
    expect(await runsOf(id)).toEqual([
      expect.objectContaining({ id: made.id, status: "completed" }),
    ]);
  });

  it.each(["Run now", "wake"])(
    "locks the %s chat before reading its mode, through the run insert",
    async (path) => {
      const who = await owner();
      const { id, dueAt } = await routine(who, who.chatId);
      // Recurring timer coalescing takes its own stronger lock. A one-shot must be safe without it.
      const row = await system.routine.update({ where: { id }, data: { crons: ["@once"] } });
      const observed: string[][] = [];
      const probe = async () => {
        observed.push(
          await system.$transaction(async (tx) => {
            // A second connection can still edit the chat but cannot switch modes (FOR UPDATE).
            const rows = { threads: who.chatId };
            expect(await lockRows(tx, rows, { mode: "noKeyUpdate", wait: "skipLocked" })).toEqual([
              who.chatId,
            ]);
            return lockRows(tx, rows, { wait: "skipLocked" });
          }),
        );
      };
      const prisma = db.prisma.$extends({
        query: {
          thread: {
            async findUnique({ args, query }) {
              if (args.where.id === who.chatId && args.select?.memberBot) await probe();
              return query(args);
            },
          },
          run: {
            async create({ args, query }) {
              await probe();
              return query(args);
            },
          },
        },
      });
      const observedDeps = { ...deps, prisma: prisma as unknown as PrismaClient };
      if (path === "Run now") {
        await runAsTenant(who, () =>
          startRoutineRunNow(observedDeps, {
            routine: row,
            userId: who.userId,
            nonce: randomUUID(),
            callingRoutineId: null,
          }),
        );
      } else {
        await runAsSystem("routine wake during switch", () =>
          wakeRoutine(observedDeps, id, dueAt.toISOString()),
        );
      }
      expect(await runsOf(id)).toEqual([expect.objectContaining({ threadId: who.chatId })]);
      expect(observed).toEqual([[], []]);
      await probe();
      expect(observed.at(-1)).toEqual([who.chatId]);
    },
  );

  it("rejects stale or foreign daily digest targets and retries in the owner's private chat", async () => {
    const who = await owner();
    await saveDozoDailyDigest(deps, who.userId, {
      botId: who.botId,
      minute: 8 * 60,
      spaceId: who.spaceId,
    });
    const { id } = await system.routine.findFirstOrThrow({ where: { botId: who.botId } });
    const dueAt = new Date(Math.floor((Date.now() - 5 * MINUTE) / MINUTE) * MINUTE);
    const digest = await system.routine.update({
      where: { id },
      data: { threadId: who.chatId, nextRunAt: dueAt },
    });
    const { mine, theirs, otherSpaceChat } = await makePrivate(who);
    await system.run.create({
      data: {
        spaceId: who.spaceId,
        botId: who.botId,
        userId: who.userId,
        threadId: mine,
        prompt: "Ask",
        status: "waiting_input",
        trigger: "user",
      },
    });
    const send = (threadId: string) =>
      runAsSystem("stale daily digest", () =>
        dozoSendDailyDigest(deps, digest, { id: who.botId }, { id: threadId }, dueAt),
      );
    await expect(send(who.chatId!)).rejects.toBeInstanceOf(ChatMovedError);
    await expect(send(theirs)).rejects.toBeInstanceOf(IsolationError);
    await expect(send(otherSpaceChat)).rejects.toBeInstanceOf(ChatMovedError);
    expect((await system.routine.findUniqueOrThrow({ where: { id } })).nextRunAt).toEqual(dueAt);
    await wake(id, dueAt);
    await wake(id, dueAt);
    expect(
      await system.message.findMany({
        where: { threadId: { in: [who.mainId, who.chatId!, mine, theirs] } },
        select: { threadId: true, role: true },
      }),
    ).toEqual([{ threadId: mine, role: "bot" }]);
    expect(await runsOf(id)).toHaveLength(0);
  });

  it("runs in the main chat, as before, for a bot without extra chats", async () => {
    const who = await owner(false);
    for (const threadId of [null, who.mainId]) {
      const { id, dueAt } = await routine(who, threadId);
      await wake(id, dueAt);
      expect(await runsOf(id)).toEqual([expect.objectContaining({ threadId: who.mainId })]);
    }
    expect(await notesIn(who.mainId)).toEqual([]);
  });

  it("runs in the bot's open extra chat it points at, and leaves the main chat alone", async () => {
    const who = await owner();
    const { id, dueAt } = await routine(who, who.chatId);
    await wake(id, dueAt);
    expect(await runsOf(id)).toEqual([expect.objectContaining({ threadId: who.chatId })]);
    expect(await system.run.count({ where: { threadId: who.mainId } })).toBe(0);
    expect(await notesIn(who.mainId)).toEqual([]);
  });

  it("runs a routine made in an extra chat there, as the tool says, and a wait made there too", async () => {
    const who = await owner();
    const made = await runAsTenant(who, () =>
      createScheduleFromTool(deps, {
        spaceId: who.spaceId,
        botId: who.botId,
        userId: who.userId,
        threadId: who.chatId!,
        name: "Water",
        prompt: "Remind me to water",
        timezone: "UTC",
        schedule: { watch: WATCH },
      }),
    );
    if (!("ok" in made) || !made.routineId) throw new Error(JSON.stringify(made));
    expect(
      (await system.routine.findUniqueOrThrow({ where: { id: made.routineId } })).threadId,
    ).toBe(who.chatId);
    const waited = await runAsTenant(who, () =>
      dozoCreateSchedule(createScheduleFromTool, 30, deps, {
        spaceId: who.spaceId,
        botId: who.botId,
        userId: who.userId,
        threadId: who.chatId!,
        name: "deploy",
        prompt: "Report the deploy",
        timezone: "UTC",
        schedule: { watch: WATCH },
      }),
    );
    if (!("ok" in waited) || !waited.routineId) throw new Error(JSON.stringify(waited));
    const deadline = new Date(Date.now() - MINUTE);
    await system.$executeRaw`UPDATE dozo_routine_waits SET "endsAt" = ${deadline.toISOString()}::timestamptz WHERE "routineId" = ${waited.routineId}`;
    await system.routine.update({ where: { id: waited.routineId }, data: { nextRunAt: deadline } });
    await wake(waited.routineId, deadline);
    expect(await runsOf(waited.routineId)).toEqual([
      expect.objectContaining({ threadId: who.chatId }),
    ]);
  });

  it("runs in the main chat while its chat is archived, saying so once per archiving, and goes back after", async () => {
    const who = await owner();
    const { id, dueAt } = await routine(who, who.chatId, 10 * MINUTE);
    await system.user.update({ where: { id: who.userId }, data: { locale: "tr" } });
    let at = dueAt;
    /** The next occurrence of the every-minute routine, already due, its earlier run done. */
    const wakeNext = async () => {
      await system.run.updateMany({ where: { routineId: id }, data: { status: "completed" } });
      at = new Date(at.getTime() + MINUTE);
      await system.routine.update({ where: { id }, data: { nextRunAt: at } });
      await wake(id, at);
    };
    await archive(who.chatId!, true);
    await wake(id, at);
    await wakeNext();
    // Two runs in the main chat, one line about it, in the owner's language.
    expect((await runsOf(id)).map((each) => each.threadId)).toEqual([who.mainId, who.mainId]);
    const notes = await notesIn(who.mainId);
    expect(notes).toEqual([
      {
        blocks: [{ kind: "meta", text: dozoRoutineChatNote("Digest", "Garden", "tr") }],
        clientNonce: expect.stringMatching(`^dozo-routine-chat:${id}:${who.chatId}:\\d+$`),
      },
    ]);
    expect(await system.message.count({ where: { threadId: who.chatId! } })).toBe(0);
    // The routine keeps its chat: brought back, the next occurrence posts there, with no line.
    expect((await system.routine.findUniqueOrThrow({ where: { id } })).threadId).toBe(who.chatId);
    await archive(who.chatId!, false);
    await wakeNext();
    expect((await runsOf(id)).at(-1)).toMatchObject({ threadId: who.chatId });
    expect(await notesIn(who.mainId)).toHaveLength(1);
    // Archived again: one new line, and only one.
    await archive(who.chatId!, true);
    await wakeNext();
    await wakeNext();
    expect((await runsOf(id)).map((each) => each.threadId).slice(-2)).toEqual([
      who.mainId,
      who.mainId,
    ]);
    expect(await notesIn(who.mainId)).toHaveLength(2);
  });

  it("writes the daily digest in the main chat while its chat is archived, saying so as other routines do", async () => {
    const who = await owner();
    await saveDozoDailyDigest(deps as never, who.userId, {
      botId: who.botId,
      minute: 8 * 60,
      spaceId: who.spaceId,
    });
    const digest = await system.routine.findFirstOrThrow({ where: { botId: who.botId } });
    const dueAt = new Date(Math.floor((Date.now() - 5 * MINUTE) / MINUTE) * MINUTE);
    await system.routine.update({
      where: { id: digest.id },
      data: { threadId: who.chatId, nextRunAt: dueAt },
    });
    await archive(who.chatId!, true);
    await wake(digest.id, dueAt);
    // The digest is written from saved data, with no run, and the line says where it went.
    expect(await runsOf(digest.id)).toEqual([]);
    expect(await notesIn(who.mainId)).toHaveLength(1);
    expect(await system.message.count({ where: { threadId: who.chatId! } })).toBe(0);
  });

  it.each(["shared", "private"])(
    "keeps a group's routine in the group in %s mode",
    async (conversationMode) => {
      const who = await owner();
      const group = await system.chatGroup.create({
        data: { spaceId: who.spaceId, userId: who.userId, name: "Team" },
      });
      await system.chatGroupMember.create({ data: { groupId: group.id, botId: who.botId } });
      const groupThread = await system.thread.create({
        data: { spaceId: who.spaceId, userId: who.userId, groupId: group.id },
      });
      const { id, dueAt } = await routine(who, groupThread.id);
      await system.bot.update({ where: { id: who.botId }, data: { conversationMode } });
      await wake(id, dueAt);
      expect(await runsOf(id)).toEqual([expect.objectContaining({ threadId: groupThread.id })]);
      expect(
        await system.run.count({ where: { threadId: { in: [who.mainId, who.chatId!] } } }),
      ).toBe(0);
    },
  );

  it("never runs in another bot's chat that a routine names, nor writes a note for it", async () => {
    const who = await owner();
    const other = await system.bot.create({
      data: { spaceId: who.spaceId, userId: who.userId, name: "Scout", color: "test" },
    });
    await system.thread.create({
      data: { spaceId: who.spaceId, userId: who.userId, botId: other.id },
    });
    const theirs = await extraChat({ ...who, botId: other.id }, "Trails");
    const { id, dueAt } = await routine(who, theirs);
    await wake(id, dueAt);
    expect(await runsOf(id)).toEqual([expect.objectContaining({ threadId: who.mainId })]);
    expect(await system.run.count({ where: { threadId: theirs } })).toBe(0);
    expect(await notesIn(who.mainId)).toEqual([]);
  });

  it("holds a routine through quiet hours and runs it in its chat when they end", async () => {
    const who = await owner();
    const { id, dueAt } = await routine(who, who.chatId);
    // Read once: the test may cross into the next minute.
    const now = new Date();
    const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
    const save = (ranges: Parameters<typeof saveDozoQuietHours>[2]) =>
      saveDozoQuietHours(deps as never, who.userId, ranges);
    await save([
      {
        startMinute: (minute + 1380) % 1440,
        endMinute: (minute + 60) % 1440,
        days: DOZO_QUIET_DAYS.ALL,
      },
    ]);
    await wake(id, dueAt);
    expect(await runsOf(id)).toEqual([]);
    expect((await system.routine.findUniqueOrThrow({ where: { id } })).nextRunAt!.getTime()).toBe(
      Math.floor(now.getTime() / MINUTE) * MINUTE + 60 * MINUTE,
    );
    // Clearing the hours lets it go back to when it was due; that wake runs it in its chat.
    await save([]);
    await wake(id, dueAt);
    expect(await runsOf(id)).toEqual([expect.objectContaining({ threadId: who.chatId })]);
  });

  it("catches up a run missed by hours in its chat, and skips one missed past the window", async () => {
    const who = await owner();
    const late = await routine(who, who.chatId, 2 * HOUR);
    await wake(late.id, late.dueAt);
    expect(await runsOf(late.id)).toEqual([expect.objectContaining({ threadId: who.chatId })]);
    const missed = await routine(who, who.chatId, DOZO_ROUTINE_CATCH_UP_MS + HOUR, true);
    await wake(missed.id, missed.dueAt);
    expect(await runsOf(missed.id)).toEqual([]);
    expect(await system.run.count({ where: { threadId: who.mainId } })).toBe(0);
  });

  it("folds a tick into the one still queued in its chat, as it does in the main chat", async () => {
    const who = await owner();
    const { id, dueAt } = await routine(who, who.chatId, 5 * MINUTE);
    await wake(id, dueAt);
    // The next occurrence comes due while the first run still waits in the chat's queue.
    const next = new Date(dueAt.getTime() + MINUTE);
    await system.routine.update({ where: { id }, data: { nextRunAt: next } });
    await wake(id, next);
    expect((await system.routine.findUniqueOrThrow({ where: { id } })).lastRunAt).not.toBeNull();
    expect(await runsOf(id)).toEqual([
      expect.objectContaining({ threadId: who.chatId, status: "queued" }),
    ]);
  });

  it("never retries a failed run in a shared extra chat hidden by private mode", async () => {
    const who = await owner();
    const { id, dueAt } = await routine(who, who.chatId);
    await wake(id, dueAt);
    const [failed] = await runsOf(id);
    await system.run.update({ where: { id: failed!.id }, data: { status: "failed" } });
    await system.routine.update({
      where: { id },
      data: { nextRunAt: new Date(Date.now() + 6 * HOUR) },
    });
    await makePrivate(who);
    const notifications = { send: vi.fn(async () => undefined) } as never;
    await runAsSystem("routine retry after switch", () =>
      retryRoutineRun({ ...deps, notifications }, failed!.id),
    );
    expect(await runsOf(id)).toEqual([
      expect.objectContaining({ threadId: who.chatId, status: "failed" }),
    ]);
  });

  it("retries a failed run in its open chat, and not in an archived one", async () => {
    const who = await owner();
    const { id, dueAt } = await routine(who, who.chatId);
    await wake(id, dueAt);
    const [failed] = await runsOf(id);
    await system.run.update({ where: { id: failed!.id }, data: { status: "failed" } });
    // The next occurrence is far enough away for a retry to be worth it.
    await system.routine.update({
      where: { id },
      data: { nextRunAt: new Date(Date.now() + 6 * HOUR), prompt: "Edited after failure" },
    });
    await runAsSystem("routine retry", () => retryRoutineRun(deps, failed!.id));
    const runs = await runsOf(id);
    expect(runs).toHaveLength(2);
    expect(runs[1]).toMatchObject({ threadId: who.chatId });
    const retried = await system.run.findUniqueOrThrow({
      where: { id: runs[1]!.id },
      select: {
        prompt: true,
        retryOfRunId: true,
        routinePromptPluginFree: true,
        routinePromptLength: true,
      },
    });
    expect(retried).toEqual({
      prompt: "Summarize",
      retryOfRunId: failed!.id,
      routinePromptPluginFree: true,
      routinePromptLength: "Summarize".length,
    });

    const later = await owner();
    const second = await routine(later, later.chatId);
    await wake(second.id, second.dueAt);
    const [lost] = await runsOf(second.id);
    await system.run.update({ where: { id: lost!.id }, data: { status: "failed" } });
    await system.routine.update({
      where: { id: second.id },
      data: { nextRunAt: new Date(Date.now() + 6 * HOUR) },
    });
    await archive(later.chatId!, true);
    deps.notifications = { send: vi.fn(async () => undefined) } as never;
    await runAsSystem("routine retry", () => retryRoutineRun(deps, lost!.id)).catch(
      () => undefined,
    );
    expect(await runsOf(second.id)).toHaveLength(1);
    expect(await system.run.count({ where: { threadId: later.mainId } })).toBe(0);
  });

  it("counts a bot's sends from every chat against the one daily limit", async () => {
    const who = await owner();
    await system.$executeRaw`
      INSERT INTO dozo_send_limits ("userId", "dailySends") VALUES (${who.userId}, 1)`;
    const context = (threadId: string) =>
      ({
        deps: { prisma: system },
        run: { userId: who.userId, threadId },
        thread: { id: threadId },
        bot: { id: who.botId },
      }) as unknown as RunContext;
    const call = {
      name: "send_email",
      args: {},
      viaConnector: false,
      connectorChanges: 0,
      approved: false,
    };
    expect(await dozoSendLimitGate(context(who.chatId!), { ...call, args: {} }, "allow")).toBe(
      "allow",
    );
    expect(await dozoSendLimitGate(context(who.mainId), { ...call, args: {} }, "allow")).toBe(
      "ask",
    );
  });
});

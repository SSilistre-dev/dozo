import { BUILTIN_TOOL_NAMES } from "@rakazo/contracts";
import {
  outsideRunToolRequiresApproval,
  toolRequiresApproval,
  toolResultTaintsRun,
} from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import { routineRunHandlers, runsLimit } from "./dozo-routine-run-tools.js";
import type { RoutineScope } from "./dozo-routine-runs.js";
import {
  dozoWithLastRuns,
  listRoutineRunsForBot,
  RUN_REPLY_EXCERPT_LENGTH,
} from "./dozo-routine-runs.js";
import { SCHEDULE_RUNS_DEFAULT, SCHEDULE_RUNS_MAX } from "./dozo-routine-runs.tool-definition.js";
import { reachesManagedRoutines } from "./routines/routine-target.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ToolCall } from "./runs/tools/run-tool-gate.js";
import type { ToolRequest } from "./runs/tools/run-tool-request.js";
import { prepareToolRequest } from "./runs/tools/run-tool-request.js";
import {
  BUILTIN_AGENT_TOOL_NAMES,
  READ_ONLY_AGENT_TOOLS,
} from "./runs/tools/run-tool-selection.js";
import { CORE_BUILTIN_TOOL_NAMES } from "./tools/builtin-tool-bridge.js";
import { SCHEDULE_TOOL_NAMES } from "./tools/schedule-tools.js";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 9, minute));

type RunRow = {
  id: string;
  threadId: string;
  status: string;
  error: string | null;
  lateSince: Date | null;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
};

const run = (id: string, minute: number, fields: Partial<RunRow> = {}): RunRow => ({
  id,
  threadId: "dm",
  status: "completed",
  error: null,
  lateSince: null,
  createdAt: at(minute),
  startedAt: at(minute),
  completedAt: at(minute + 1),
  ...fields,
});

const text = (value: string) => [{ kind: "text", text: value }];

/** A database holding one routine with `runs` (newest first, as the query orders them). */
function database(
  runs: RunRow[],
  replies: { runId: string | null; blocks: unknown }[] = [],
  routine: { id: string; name: string } | null = { id: "routine-1", name: "Digest" },
) {
  return {
    routine: { findFirst: vi.fn(async (_query: unknown) => routine) },
    run: { findMany: vi.fn(async (_query: { where: unknown; take: number }) => runs) },
    message: {
      findMany: vi.fn(async (_query: unknown) =>
        replies.map((reply, index) => ({ id: `m${index}`, ...reply })),
      ),
    },
    bot: {
      findMany: vi.fn(async (_query: unknown) => [] as { id: string; name: string }[]),
      findFirst: vi.fn(async (_query: unknown) => ({ conversationMode: "shared" })),
    },
  };
}

const scope: RoutineScope = {
  spaceId: "space",
  botId: "bot",
  visible: { OR: [{ memberUserId: null }] },
  memberUserId: null,
};

describe("schedule_runs", () => {
  it("is a deferred, read-only schedule tool whose result taints the run", () => {
    expect(BUILTIN_TOOL_NAMES).toContain("schedule_runs");
    expect(BUILTIN_AGENT_TOOL_NAMES.has("schedule_runs")).toBe(true);
    // Reached through find_tool, as the other schedule tools are.
    expect(CORE_BUILTIN_TOOL_NAMES.has("schedule_runs")).toBe(false);
    expect(SCHEDULE_TOOL_NAMES.has("schedule_runs")).toBe(true);
    expect(READ_ONLY_AGENT_TOOLS.has("schedule_runs")).toBe(true);
    expect(toolRequiresApproval("schedule_runs", false)).toBe(false);
    expect(outsideRunToolRequiresApproval("webhook", "schedule_runs")).toBe(false);
    // Each run's reply may repeat text from outside.
    expect(toolResultTaintsRun("schedule_runs")).toBe(true);
    expect(reachesManagedRoutines("schedule_runs", { bot_id: "other" })).toBe(true);
    expect(reachesManagedRoutines("schedule_runs", { routineId: "r" })).toBe(false);
  });

  it("shows at most the maximum, the default when the limit is missing or not a count", () => {
    expect(runsLimit(undefined)).toBe(SCHEDULE_RUNS_DEFAULT);
    expect(runsLimit("x")).toBe(SCHEDULE_RUNS_DEFAULT);
    expect(runsLimit(0)).toBe(SCHEDULE_RUNS_DEFAULT);
    expect(runsLimit(2.7)).toBe(2);
    expect(runsLimit(500)).toBe(SCHEDULE_RUNS_MAX);
  });

  it("lists runs newest first with status, times, error in words and the first reply", async () => {
    const secret = "sk-live-0123456789";
    const long = `Sent with ${secret}. ${"word ".repeat(200)}`;
    const db = database(
      [
        run("run-3", 30, { status: "running", completedAt: null }),
        run("run-2", 20, { status: "failed", error: "fetch failed", lateSince: at(19) }),
        run("run-1", 10),
        run("run-0", 0, { status: "queued", startedAt: null, completedAt: null }),
      ],
      [
        { runId: null, blocks: text("not a run's") },
        { runId: "run-1", blocks: [{ kind: "steps" }] },
        { runId: "run-1", blocks: text(long) },
        { runId: "run-1", blocks: text("a later reply") },
      ],
    );
    const result = await listRoutineRunsForBot(db as never, scope, "routine-1", 5, [secret]);
    if ("error" in result) throw new Error(result.error);
    expect(result.name).toBe("Digest");
    expect(result.runs.map((entry) => entry.status)).toEqual([
      "running",
      "failed",
      "completed",
      "queued",
    ]);
    const [running, failed, completed, queued] = result.runs;
    expect(running).toEqual({
      status: "running",
      createdAt: at(30).toISOString(),
      startedAt: at(30).toISOString(),
    });
    expect(failed).toMatchObject({ late: true, completedAt: at(21).toISOString() });
    expect(typeof failed!.error).toBe("string");
    expect(failed!.error).not.toBe("");
    expect(completed!.reply?.startsWith("Sent with ")).toBe(true);
    expect(completed!.reply).not.toContain(secret);
    expect(completed!.reply!.length).toBe(RUN_REPLY_EXCERPT_LENGTH);
    expect(queued).toEqual({ status: "queued", createdAt: at(0).toISOString() });
    // Shared chats only, and only replies posted where each run ran.
    const runQuery = db.run.findMany.mock.calls[0]![0];
    expect(runQuery).toMatchObject({ where: { thread: { memberUserId: null } }, take: 5 });
    expect(db.message.findMany.mock.calls[0]![0]).toMatchObject({
      where: { role: "bot", OR: expect.arrayContaining([{ runId: "run-1", threadId: "dm" }]) },
    });
  });

  it("reads a group's runs in the group only, and a private chat's own chats", async () => {
    const db = database([]);
    await listRoutineRunsForBot(
      db as never,
      { ...scope, groupThreadId: "group" },
      "routine-1",
      5,
      [],
    );
    expect(db.routine.findFirst.mock.calls[0]![0]).toMatchObject({
      where: { threadId: "group", bot: { archivedAt: null } },
    });
    expect(db.run.findMany.mock.calls[0]![0]).toMatchObject({ where: { threadId: "group" } });
    expect(db.message.findMany).not.toHaveBeenCalled();
    await listRoutineRunsForBot(
      db as never,
      { ...scope, memberUserId: "member" },
      "routine-1",
      5,
      [],
    );
    expect(db.run.findMany.mock.calls[1]![0]).toMatchObject({
      where: { thread: { OR: [{ memberUserId: null }, { memberUserId: "member" }] } },
    });
  });

  it("answers a routine it may not see as not found", async () => {
    const db = database([], [], null);
    await expect(listRoutineRunsForBot(db as never, scope, "hidden", 5, [])).resolves.toEqual({
      error: "Schedule not found.",
    });
    expect(db.run.findMany).not.toHaveBeenCalled();
  });
});

describe("schedule_runs handler", () => {
  function context(db: ReturnType<typeof database>, groupId: string | null = null) {
    return {
      deps: { prisma: db },
      run: { spaceId: "space", userId: "owner" },
      bot: { id: "bot", conversationMode: "shared" },
      thread: { id: "dm", groupId },
      fleetRun: { spaceId: "space", userId: "owner", botId: "bot" },
      privateMemberUserId: null,
      secrets: [],
    } as unknown as RunContext;
  }
  const call = (args: Record<string, unknown>) =>
    ({ name: "schedule_runs", args }) as unknown as ToolCall;

  it("reads this bot's routine, and only the group's in a group", async () => {
    const db = database([run("run-1", 10)]);
    const own = await routineRunHandlers.schedule_runs!(context(db), call({ routineId: " r " }));
    expect(own).toMatchObject({ routineId: "routine-1", runs: [{ status: "completed" }] });
    expect(db.routine.findFirst.mock.calls[0]![0]).toMatchObject({
      where: { id: "r", botId: "bot", spaceId: "space" },
    });
    expect(db.run.findMany.mock.calls[0]![0]).toMatchObject({ take: SCHEDULE_RUNS_DEFAULT });
    await routineRunHandlers.schedule_runs!(context(db, "g"), call({ routineId: "r", limit: 3 }));
    expect(db.routine.findFirst.mock.calls[1]![0]).toMatchObject({ where: { threadId: "dm" } });
    expect(db.run.findMany.mock.calls[1]![0]).toMatchObject({ take: 3 });
  });

  it("reaches another bot's routine by its id, and says when there is none", async () => {
    const db = database([]);
    await expect(
      routineRunHandlers.schedule_runs!(context(db), call({ routineId: "r", bot_id: "gone" })),
    ).resolves.toEqual({ error: 'No bot with id "gone". Call list_bots for ids.' });
    db.bot.findMany.mockResolvedValueOnce([{ id: "other", name: "Other" }]);
    await routineRunHandlers.schedule_runs!(context(db), call({ routineId: "r", bot_id: "other" }));
    expect(db.routine.findFirst.mock.calls[0]![0]).toMatchObject({ where: { botId: "other" } });
  });
});

describe("the request gate on schedule_runs", () => {
  function gateContext(fleetManagement: boolean, trigger = "user", ownerStartedRun = true) {
    return {
      deps: {
        prisma: {
          steeringMessage: { findFirst: async () => null },
          bot: {
            findUnique: async () => ({ fleetManagement }),
            findMany: async () => [{ id: "other", name: "Other" }],
          },
        },
      },
      run: { trigger, spaceId: "space", userId: "owner" },
      bot: { id: "bot", name: "Bot", archivedAt: null },
      fleetRun: { spaceId: "space", userId: "owner", botId: "bot" },
      state: {},
      source: { messagingChannelRun: false, ownerStartedRun },
      privateMemberUserId: null,
      runId: "run",
    } as unknown as RunContext;
  }
  const request = (args: Record<string, unknown>) =>
    ({ name: "schedule_runs", args, executionId: "call-1" }) as unknown as ToolRequest;

  it("refuses another bot's routines without bot management", async () => {
    const asked = request({ routineId: "r", bot_id: "other" });
    await expect(prepareToolRequest(gateContext(false), asked)).resolves.toEqual({
      error: "Bot management is off for this bot, so it reaches only its own routines.",
    });
  });

  it("holds another bot's run replies for approval in a run nobody is watching", async () => {
    const asked = request({ routineId: "r", bot_name: "Other" });
    await expect(prepareToolRequest(gateContext(true, "webhook", false), asked)).resolves.toBe(
      undefined,
    );
    expect(asked).toMatchObject({
      heldForApproval: true,
      args: { routineId: "r", bot_id: "other", bot_name: "Other" },
    });
    const own = request({ routineId: "r", bot_id: "other" });
    await prepareToolRequest(gateContext(true), own);
    expect(own.heldForApproval).toBeUndefined();
  });
});

describe("schedule_list's last run", () => {
  it("adds each routine's latest run in one query", async () => {
    const queryRaw = vi.fn(async () => [{ routineId: "a", status: "failed", at: at(5) }]);
    const listed = { note: "n", routines: [{ routineId: "a" }, { routineId: "b" }] };
    const shown = await dozoWithLastRuns(
      { $queryRaw: queryRaw } as never,
      { spaceId: "space", memberUserId: null },
      listed,
    );
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(shown).toEqual({
      note: "n",
      routines: [
        { routineId: "a", lastRun: { status: "failed", at: at(5).toISOString() } },
        { routineId: "b" },
      ],
    });
    const none = { routines: [] };
    await expect(dozoWithLastRuns({ $queryRaw: queryRaw } as never, scope, none)).resolves.toBe(
      none,
    );
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });
});

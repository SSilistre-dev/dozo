import type { BackgroundJob } from "@rakazo/adapter-kit";
import { BUILTIN_TOOL_NAMES } from "@rakazo/contracts";
import { outsideRunToolRequiresApproval, toolRequiresApproval } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import type { RunNowRoutine } from "./dozo-routine-run-now.js";
import { findRunNowRoutine, runNowRefusal, startRoutineRunNow } from "./dozo-routine-run-now.js";
import { prepareRunNowRequest, routineRunHandlers } from "./dozo-routine-run-tools.js";
import type { RoutineScope } from "./dozo-routine-runs.js";
import { reachesManagedRoutines } from "./routines/routine-target.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ToolCall } from "./runs/tools/run-tool-gate.js";
import { selectBuiltinToolsForRun } from "./runs/tools/run-tool-selection.js";
import { CORE_BUILTIN_TOOL_NAMES } from "./tools/builtin-tool-bridge.js";
import { builtinAgentTools } from "./tools/builtin.tool-definition.js";
import { filterBuiltinToolsForRun, SCHEDULE_TOOL_NAMES } from "./tools/schedule-tools.js";

type Handler = (args: Record<string, unknown>) => unknown;

/**
 * A database where every read finds nothing unless `answers` says otherwise, recording each call.
 * A transaction runs on the same fakes.
 */
function fakeDb(answers: Record<string, Record<string, Handler>> = {}) {
  const calls: { model: string; method: string; args: Record<string, unknown> }[] = [];
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_, method: string) => async (args: Record<string, unknown>) => {
          calls.push({ model: name, method, args });
          const answer = answers[name]?.[method];
          if (answer) return answer(args);
          return method === "findMany" ? [] : method === "count" ? 0 : null;
        },
      },
    );
  const prisma: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_, name: string) =>
        name === "$transaction"
          ? async (work: (tx: unknown) => unknown) => work(prisma)
          : name === "$queryRaw"
            ? async () => []
            : model(name),
    },
  );
  const jobs: BackgroundJob[] = [];
  const enqueue = async (job: BackgroundJob) => {
    jobs.push(job);
  };
  const created = (method: string) =>
    calls.filter((call) => call.method === method).map((call) => [call.model, call.args.data]);
  const deps = { prisma: prisma as never, jobs: { enqueue } };
  return { prisma: prisma as never, calls, jobs, deps, created };
}

const scope: RoutineScope = {
  spaceId: "space",
  botId: "bot",
  visible: { OR: [{ memberUserId: null }] },
  memberUserId: null,
};

const routine: RunNowRoutine = {
  id: "routine-1",
  name: "Digest",
  botId: "bot",
  spaceId: "space",
  userId: "owner",
  memberUserId: null,
  threadId: null,
};

const sharedBot = {
  bot: {
    findFirst: () => ({ id: "bot", conversationMode: "shared", thread: { id: "main" } }),
  },
};

describe("schedule_run_now", () => {
  it("is a deferred schedule tool that asks like any action and never runs in a routine run", () => {
    expect(BUILTIN_TOOL_NAMES).toContain("schedule_run_now");
    expect(CORE_BUILTIN_TOOL_NAMES.has("schedule_run_now")).toBe(false);
    expect(SCHEDULE_TOOL_NAMES.has("schedule_run_now")).toBe(true);
    expect(toolRequiresApproval("schedule_run_now", false)).toBe(true);
    expect(outsideRunToolRequiresApproval("webhook", "schedule_run_now")).toBe(true);
    expect(reachesManagedRoutines("schedule_run_now", { bot_name: "Other" })).toBe(true);
    const names = (tools: { name: string }[]) => tools.map((tool) => tool.name);
    expect(names(filterBuiltinToolsForRun(builtinAgentTools, "routine"))).not.toContain(
      "schedule_run_now",
    );
    expect(names(filterBuiltinToolsForRun(builtinAgentTools, "user"))).toContain(
      "schedule_run_now",
    );
  });

  it("is offered in the owner's own runs only", () => {
    const offered = (trigger: string) =>
      selectBuiltinToolsForRun({
        trigger,
        graphicalToolsAllowed: false,
        groupId: null,
        semanticMemoryEnabled: false,
        messagingChannelRun: false,
      }).map((tool) => tool.name);
    expect(offered("user")).toContain("schedule_run_now");
    expect(offered("user")).toContain("schedule_runs");
    expect(offered("webhook")).not.toContain("schedule_run_now");
    expect(offered("bot_message")).not.toContain("schedule_run_now");
    expect(offered("routine")).not.toContain("schedule_run_now");
  });

  it("finds a routine by id or one exact name", async () => {
    expect(await findRunNowRoutine(fakeDb().prisma, scope, {})).toEqual({
      error: "Provide routineId or the exact schedule name to run.",
    });
    const twice = fakeDb({ routine: { count: () => 2 } });
    expect(await findRunNowRoutine(twice.prisma, scope, { name: " Digest " })).toEqual({
      error: 'More than one schedule is named "Digest". Pass routineId instead.',
    });
    expect(await findRunNowRoutine(fakeDb().prisma, scope, { routineId: "gone" })).toEqual({
      error: "Schedule not found.",
    });
    const once = fakeDb({ routine: { count: () => 1, findFirst: () => routine } });
    expect(await findRunNowRoutine(once.prisma, scope, { name: "Digest" })).toBe(routine);
    expect(once.calls.at(-1)!.args).toMatchObject({
      where: { name: "Digest", botId: "bot", bot: { archivedAt: null } },
    });
  });

  it("refuses the calling run's own routine and one already running", async () => {
    expect(await runNowRefusal(fakeDb().prisma, "routine-1", "routine-1")).toBe(
      "A schedule cannot start itself.",
    );
    const busy = fakeDb({ run: { findFirst: () => ({ id: "run" }) } });
    expect(await runNowRefusal(busy.prisma, "routine-1", null)).toBe("It is already running.");
    expect(await runNowRefusal(fakeDb().prisma, "routine-1", "other")).toBeUndefined();
  });
});

describe("startRoutineRunNow", () => {
  const input = { routine, userId: "caller", nonce: "routine-run:caller:key", callingRoutineId: null };

  it("makes one task and one routine run in the routine's chat, then wakes it", async () => {
    const db = fakeDb({
      ...sharedBot,
      routine: {
        findUnique: () => ({
          prompt: "Summarize",
          modelProvider: "provider",
          modelId: "model",
          thinkingLevel: null,
        }),
      },
      run: {
        // The first lookup is the nonce's, the second whether a run is active.
        findFirst: () => null,
        create: () => ({ id: "new-run", threadId: "main" }),
      },
      task: { create: () => ({ id: "task" }) },
      thread: { findUnique: () => ({ bot: { conversationMode: "shared" }, memberBot: null }) },
    });
    await expect(startRoutineRunNow(db.deps, input)).resolves.toEqual({
      id: "new-run",
      threadId: "main",
    });
    expect(db.created("create")).toEqual([
      [
        "task",
        {
          spaceId: "space",
          botId: "bot",
          threadId: "main",
          userId: "caller",
          prompt: "Summarize",
          status: "queued",
        },
      ],
      [
        "run",
        expect.objectContaining({
          threadId: "main",
          taskId: "task",
          userId: "caller",
          status: "queued",
          trigger: "routine",
          routineId: "routine-1",
          modelProvider: "provider",
          modelId: "model",
          modelPinned: true,
          clientNonce: "routine-run:caller:key",
        }),
      ],
    ]);
    expect(db.jobs).toHaveLength(1);
  });

  it("returns the run a replayed call already made, before any refusal", async () => {
    const db = fakeDb({ run: { findFirst: () => ({ id: "made", threadId: "main" }) } });
    await expect(startRoutineRunNow(db.deps, { ...input, callingRoutineId: "routine-1" })).resolves
      .toEqual({ id: "made", threadId: "main" });
    expect(db.created("create")).toEqual([]);
    expect(db.jobs).toEqual([]);
  });

  it("starts nothing for a routine it may not run", async () => {
    await expect(
      startRoutineRunNow(fakeDb().deps, { ...input, callingRoutineId: "routine-1" }),
    ).resolves.toEqual({ error: "A schedule cannot start itself." });
    await expect(startRoutineRunNow(fakeDb().deps, input)).resolves.toEqual({
      error: "Schedule not found.",
    });
    // A member's own routine on a bot that is shared again has no chat to run in.
    await expect(
      startRoutineRunNow(fakeDb(sharedBot).deps, {
        ...input,
        routine: { ...routine, memberUserId: "member" },
      }),
    ).resolves.toEqual({ error: "This schedule's chat is hidden while the bot is shared." });
    // Deleted while it was being started.
    const gone = fakeDb(sharedBot);
    await expect(startRoutineRunNow(gone.deps, input)).resolves.toEqual({
      error: "Schedule not found.",
    });
    expect(gone.created("create")).toEqual([]);
  });

  it("returns the run a concurrent replay committed, and rethrows anything else", async () => {
    let lookups = 0;
    const unique = Object.assign(new Error("unique"), { code: "P2002" });
    const raced = fakeDb({
      ...sharedBot,
      routine: { findUnique: () => ({ prompt: "p", modelProvider: null, modelId: null }) },
      task: {
        create: () => {
          throw unique;
        },
      },
      run: {
        findFirst: () => (++lookups === 3 ? { id: "theirs", threadId: "main" } : null),
      },
    });
    await expect(startRoutineRunNow(raced.deps, input)).resolves.toEqual({
      id: "theirs",
      threadId: "main",
    });
    const broken = fakeDb({
      ...sharedBot,
      routine: { findUnique: () => ({ prompt: "p", modelProvider: null, modelId: null }) },
      task: {
        create: () => {
          throw new Error("down");
        },
      },
    });
    await expect(startRoutineRunNow(broken.deps, input)).rejects.toThrow("down");
  });
});

describe("schedule_run_now in a run", () => {
  function context(db: ReturnType<typeof fakeDb>, routineId: string | null = null) {
    return {
      deps: db.deps,
      run: { spaceId: "space", userId: "caller", routineId },
      bot: { id: "bot", conversationMode: "shared" },
      thread: { id: "main", groupId: null },
      fleetRun: { spaceId: "space", userId: "caller", botId: "bot" },
      privateMemberUserId: null,
      secrets: [],
    } as unknown as RunContext;
  }
  const finish = async (result: unknown) => result;

  it("names the routine on its card and replays its id", async () => {
    const db = fakeDb({ routine: { findFirst: () => routine } });
    await expect(
      prepareRunNowRequest(context(db), { name: "Digest", bot_id: "other", bot_name: "Other" }),
    ).resolves.toEqual({ error: expect.any(String) });
    const own = await prepareRunNowRequest(context(db), { name: "Digest" });
    expect(own).toEqual({
      args: { routineId: "routine-1", name: "Digest" },
      summary: { title: "Run “Digest” now?", lines: [] },
    });
    const managed = fakeDb({
      routine: { findFirst: () => routine },
      bot: {
        findMany: () => [{ id: "other", name: "Other", thread: { id: "theirs" } }],
        findFirst: () => ({ conversationMode: "shared" }),
      },
    });
    const theirs = await prepareRunNowRequest(context(managed), {
      routineId: "routine-1",
      bot_id: "other",
      bot_name: "Other",
    });
    expect(theirs).toMatchObject({ summary: { lines: ["Bot: Other"] } });
    await expect(
      prepareRunNowRequest(context(db, "routine-1"), { routineId: "routine-1" }),
    ).resolves.toEqual({ error: "A schedule cannot start itself." });
    await expect(prepareRunNowRequest(context(fakeDb()), { routineId: "x" })).resolves.toEqual({
      error: "Schedule not found.",
    });
  });

  it("starts the run under a key of the call and says where its reply goes", async () => {
    const db = fakeDb({
      ...sharedBot,
      routine: {
        findFirst: () => routine,
        findUnique: () => ({ prompt: "p", modelProvider: null, modelId: null }),
      },
      run: { create: () => ({ id: "new-run", threadId: "main" }) },
      task: { create: () => ({ id: "task" }) },
    });
    const call = {
      name: "schedule_run_now",
      args: { routineId: "routine-1", name: "Digest" },
      effectKey: "run:schedule_run_now:abc",
      finish,
    } as unknown as ToolCall;
    await expect(routineRunHandlers.schedule_run_now!(context(db), call)).resolves.toEqual({
      ok: true,
      runId: "new-run",
      routineId: "routine-1",
      name: "Digest",
      note: "Started; its reply appears in this chat. Use schedule_runs to check how it went.",
    });
    expect(db.created("create").at(-1)![1]).toMatchObject({
      clientNonce: "routine-run:caller:run:schedule_run_now:abc",
    });
    const found = fakeDb({
      run: { findFirst: () => ({ id: "made", threadId: "group" }) },
      routine: { findFirst: () => routine },
    });
    await expect(routineRunHandlers.schedule_run_now!(context(found), call)).resolves.toMatchObject(
      { runId: "made", note: expect.stringContaining("the chat it posts in") },
    );
    await expect(
      routineRunHandlers.schedule_run_now!(context(fakeDb()), call),
    ).resolves.toEqual({ error: "Schedule not found." });
    await expect(
      routineRunHandlers.schedule_run_now!(context(found, "routine-1"), call),
    ).resolves.toMatchObject({ runId: "made" });
    const busy = fakeDb({
      routine: { findFirst: () => routine },
      run: { findFirst: (args) => ("clientNonce" in (args.where as object) ? null : { id: "r" }) },
    });
    await expect(routineRunHandlers.schedule_run_now!(context(busy), call)).resolves.toEqual({
      error: "It is already running.",
    });
  });
});

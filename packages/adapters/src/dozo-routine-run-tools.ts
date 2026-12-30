import type { FleetCardSummary } from "./approvals/approval-ask.js";
import type { RunNowRoutine } from "./dozo-routine-run-now.js";
import { findRunNowRoutine, runNowRefusal, startRoutineRunNow } from "./dozo-routine-run-now.js";
import type { RoutineScope } from "./dozo-routine-runs.js";
import { listRoutineRunsForBot } from "./dozo-routine-runs.js";
import {
  SCHEDULE_RUN_NOW_TOOL,
  SCHEDULE_RUNS_DEFAULT,
  SCHEDULE_RUNS_MAX,
  SCHEDULE_RUNS_TOOL,
} from "./dozo-routine-runs.tool-definition.js";
import { findRoutinesTarget } from "./routines/routine-target.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ToolHandlers } from "./runs/tools/run-tool-gate.js";
import { routineVisibilityFor } from "./runs/tools/run-tools-tasks.js";
import { cardName } from "./tools/fleet-tools.js";

/** The routines a call reaches, as schedule_list and schedule_cancel resolve them. */
async function routineScope(
  ctx: RunContext,
  name: string,
  args: Record<string, unknown>,
): Promise<RoutineScope | { error: string }> {
  const { deps, fleetRun, bot, thread, run } = ctx;
  const target = await findRoutinesTarget(
    { prisma: deps.prisma, fleetRun, botId: bot.id, thread },
    name,
    args,
  );
  if ("error" in target) return target;
  return {
    spaceId: run.spaceId,
    botId: target.botId,
    ...(target.groupThreadId ? { groupThreadId: target.groupThreadId } : {}),
    visible: await routineVisibilityFor(ctx, target.botId),
    memberUserId: ctx.privateMemberUserId,
  };
}

export function runsLimit(value: unknown): number {
  const limit = Math.trunc(Number(value));
  return limit >= 1 ? Math.min(limit, SCHEDULE_RUNS_MAX) : SCHEDULE_RUNS_DEFAULT;
}

async function runNowRoutine(
  ctx: RunContext,
  args: Record<string, unknown>,
): Promise<RunNowRoutine | { error: string }> {
  if (
    ctx.run.trigger === "routine" ||
    !ctx.trust.directOwnerChatRun ||
    ctx.source.messagingChannelRun
  )
    return { error: "Only the owner's own chat can start a schedule now." };
  const scope = await routineScope(ctx, SCHEDULE_RUN_NOW_TOOL, args);
  if ("error" in scope) return scope;
  return findRunNowRoutine(ctx.deps.prisma, scope, {
    routineId: typeof args.routineId === "string" ? args.routineId : undefined,
    name: typeof args.name === "string" ? args.name : undefined,
  });
}

/**
 * A schedule_run_now call before the approval gate: the refusal that ends it with no card, or the
 * call as its approval replays it, by the routine's id, with the card naming the routine.
 */
export async function prepareRunNowRequest(
  ctx: RunContext,
  args: Record<string, unknown>,
): Promise<{ error: string } | { args: Record<string, unknown>; summary: FleetCardSummary }> {
  const routine = await runNowRoutine(ctx, args);
  if ("error" in routine) return routine;
  const refused = await runNowRefusal(ctx.deps.prisma, routine.id, ctx.run.routineId);
  if (refused) return { error: refused };
  const { routineId: _id, name: _name, ...rest } = args;
  return {
    args: { ...rest, routineId: routine.id, name: routine.name },
    summary: {
      title: `Run “${cardName(routine.name)}” now?`,
      lines: typeof rest.bot_name === "string" ? [`Bot: ${rest.bot_name}`] : [],
    },
  };
}

export const routineRunHandlers: ToolHandlers = {
  async [SCHEDULE_RUNS_TOOL](ctx, call) {
    const scope = await routineScope(ctx, call.name, call.args);
    if ("error" in scope) return scope;
    return listRoutineRunsForBot(
      ctx.deps.prisma,
      scope,
      String(call.args.routineId ?? "").trim(),
      runsLimit(call.args.limit),
      ctx.secrets,
    );
  },
  async [SCHEDULE_RUN_NOW_TOOL](ctx, call) {
    const { deps, run, thread } = ctx;
    const routine = await runNowRoutine(ctx, call.args);
    if ("error" in routine) return call.finish(routine);
    const started = await startRoutineRunNow(deps, {
      routine,
      userId: run.userId,
      // The call's effect key is the same on a retry and after an approval.
      nonce: `routine-run:${run.userId}:${call.effectKey}`,
      callingRoutineId: run.routineId,
    });
    if ("error" in started) return call.finish(started);
    const where = started.threadId === thread.id ? "this chat" : "the chat it posts in";
    return call.finish({
      ok: true,
      runId: started.id,
      routineId: routine.id,
      name: routine.name,
      note: `Started; its reply appears in ${where}. Use schedule_runs to check how it went.`,
    });
  },
};

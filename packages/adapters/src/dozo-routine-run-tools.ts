import type { RoutineScope } from "./dozo-routine-runs.js";
import { listRoutineRunsForBot } from "./dozo-routine-runs.js";
import {
  SCHEDULE_RUNS_DEFAULT,
  SCHEDULE_RUNS_MAX,
  SCHEDULE_RUNS_TOOL,
} from "./dozo-routine-runs.tool-definition.js";
import { findRoutinesTarget } from "./routines/routine-target.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ToolHandlers } from "./runs/tools/run-tool-gate.js";
import { routineVisibilityFor } from "./runs/tools/run-tools-tasks.js";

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
};

import { normalizeRunError, redactSecrets, runFailureError, truncatePlainText } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { memberVisibleWhere, Prisma, storedMessageBlocks } from "@rakazo/db";
import { messageBlocksText } from "./runs/assembly/run-replies.prompt.js";

/** How much of a run's first reply schedule_runs shows. */
export const RUN_REPLY_EXCERPT_LENGTH = 500;

/** The routines a schedule tool call reaches and the chats whose runs it may read. */
export type RoutineScope = {
  spaceId: string;
  botId: string;
  /** In a group, only the group's routines and what they posted there. */
  groupThreadId?: string;
  /** routineVisibleWhere for the calling run. */
  visible: Prisma.RoutineWhereInput;
  /** The member of a private chat, whose own chats it may read; null reads shared chats only. */
  memberUserId: string | null;
};

const NOT_FOUND = { error: "Schedule not found." } as const;

export function scopedRoutineWhere(scope: RoutineScope): Prisma.RoutineWhereInput {
  return {
    spaceId: scope.spaceId,
    botId: scope.botId,
    bot: { archivedAt: null },
    ...(scope.groupThreadId ? { threadId: scope.groupThreadId } : {}),
    AND: [scope.visible],
  };
}

/**
 * A routine's latest runs, newest first, as the calling run may see them: what a run posted in a
 * chat it may not read (another member's private chat, or outside the group) is not shown.
 */
export async function listRoutineRunsForBot(
  prisma: Pick<PrismaClient, "routine" | "run" | "message">,
  scope: RoutineScope,
  routineId: string,
  limit: number,
  secrets: string[],
) {
  const routine = await prisma.routine.findFirst({
    where: { ...scopedRoutineWhere(scope), id: routineId },
    select: { id: true, name: true },
  });
  if (!routine) return NOT_FOUND;
  const runs = await prisma.run.findMany({
    where: {
      routineId: routine.id,
      spaceId: scope.spaceId,
      botId: scope.botId,
      ...(scope.groupThreadId
        ? { threadId: scope.groupThreadId }
        : {
            thread: scope.memberUserId
              ? memberVisibleWhere(scope.memberUserId)
              : { memberUserId: null },
          }),
    },
    select: {
      id: true,
      threadId: true,
      status: true,
      error: true,
      lateSince: true,
      createdAt: true,
      startedAt: true,
      completedAt: true,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
  });
  const replies = runs.length
    ? await prisma.message.findMany({
        where: { role: "bot", OR: runs.map((run) => ({ runId: run.id, threadId: run.threadId })) },
        orderBy: { seq: "asc" },
        select: { id: true, runId: true, blocks: true },
      })
    : [];
  const firstReply = new Map<string, string>();
  for (const reply of replies) {
    if (!reply.runId || firstReply.has(reply.runId)) continue;
    const text = messageBlocksText(storedMessageBlocks(reply)).trim();
    if (text) firstReply.set(reply.runId, text);
  }
  return {
    routineId: routine.id,
    name: routine.name,
    runs: runs.map((run) => {
      const failure = runFailureError({ type: `run.${run.status}`, payload: { error: run.error } });
      const reply = firstReply.get(run.id);
      return {
        status: run.status,
        createdAt: run.createdAt.toISOString(),
        ...(run.startedAt ? { startedAt: run.startedAt.toISOString() } : {}),
        ...(run.completedAt ? { completedAt: run.completedAt.toISOString() } : {}),
        ...(run.lateSince ? { late: true } : {}),
        ...(failure ? { error: normalizeRunError(failure).summary } : {}),
        // Redacted before it is cut, so no secret survives as a stub.
        ...(reply
          ? { reply: truncatePlainText(redactSecrets(reply, secrets), RUN_REPLY_EXCERPT_LENGTH) }
          : {}),
      };
    }),
  };
}

/**
 * schedule_list with each routine's latest run the calling run may see, in one query: its status
 * and when it ended, or started while it has not.
 */
export async function dozoWithLastRuns<T extends { routines: { routineId: string }[] }>(
  prisma: Pick<PrismaClient, "$queryRaw">,
  scope: { spaceId: string; memberUserId: string | null },
  listed: T,
): Promise<T> {
  const ids = listed.routines.map((routine) => routine.routineId);
  if (ids.length === 0) return listed;
  // Run times are `timestamp` columns, read as UTC whatever the session's zone.
  const rows = await prisma.$queryRaw<{ routineId: string; status: string; at: Date }[]>(Prisma.sql`
    SELECT r.id AS "routineId", last.status, last.at
    FROM unnest(${ids}::text[]) AS r(id)
    CROSS JOIN LATERAL (
      SELECT x.status, COALESCE(x."completedAt", x."startedAt", x."createdAt") AS at
      FROM runs x
      JOIN threads t ON t.id = x."threadId"
      WHERE x."routineId" = r.id AND x."spaceId" = ${scope.spaceId}
        AND (t."memberUserId" IS NULL OR t."memberUserId" = ${scope.memberUserId}::text)
      ORDER BY x."createdAt" DESC, x.id DESC
      LIMIT 1
    ) last`);
  const last = new Map(
    rows.map((row) => [row.routineId, { status: row.status, at: row.at.toISOString() }]),
  );
  return {
    ...listed,
    routines: listed.routines.map((routine) => {
      const lastRun = last.get(routine.routineId);
      return lastRun ? { ...routine, lastRun } : routine;
    }),
  };
}

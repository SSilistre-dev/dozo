import { ACTIVE_RUN_STATUSES } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { readMessageBlocks } from "@rakazo/db";
import type { RevisionHistory, RevisionTurn } from "./dozo-message-revision-plan.js";

// A chat's newest person turns as read from the database (dozo-message-revision.ts).

type Db = Pick<Prisma.TransactionClient, "message" | "run" | "event" | "externalEffect">;

/**
 * The events of a run that only talked. Any other type, one added later included, may mean the run
 * did something outside the chat, so its turn cannot be undone. A test holds every known type to
 * one side or the other.
 */
export const QUIET_EVENT_TYPES = [
  "thread.message.created",
  "thread.message.updated",
  "thread.progress",
  "thread.meta",
  "run.started",
  "run.steering.claimed",
  "run.checkpointed",
  "run.completed",
  "run.failed",
  "run.cancelled",
  "usage.recorded",
  "computer.status",
  "heartbeat",
];
/** How many of the newest person turns can change; older ones are past what a chat shows first. */
export const REVISION_TURNS = 25;

/** Reads the chat's newest person turns and what answered each. */
export async function loadRevisionHistory(
  db: Db,
  thread: { id: string; historyCompactedUpToSeq: number | null },
  caller: { learnsTurns: boolean },
): Promise<RevisionHistory> {
  const asks = await db.message.findMany({
    where: { threadId: thread.id, role: "user" },
    orderBy: { seq: "desc" },
    take: REVISION_TURNS,
    select: { id: true, seq: true, authorUserId: true, clientNonce: true, blocks: true },
  });
  const oldest = asks.at(-1);
  const base = {
    compactedUpToSeq: thread.historyCompactedUpToSeq,
    learnsTurns: caller.learnsTurns,
  };
  if (!oldest) return { ...base, busy: false, turns: [], lastMessageId: null };
  const [runs, after, busy] = await Promise.all([
    db.run.findMany({
      where: { threadId: thread.id, sourceMessageId: { in: asks.map((ask) => ask.id) } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        sourceMessageId: true,
        status: true,
        trigger: true,
        userId: true,
        messagingMirroredAt: true,
        task: { select: { prompt: true } },
      },
    }),
    db.message.findMany({
      where: { threadId: thread.id, seq: { gt: oldest.seq }, role: { not: "user" } },
      orderBy: { seq: "asc" },
      select: { id: true, seq: true, role: true, runId: true, blocks: true },
    }),
    db.run.count({ where: { threadId: thread.id, status: { in: [...ACTIVE_RUN_STATUSES] } } }),
  ]);
  const runId = { in: runs.map((run) => run.id) };
  const [events, effects] = await Promise.all([
    db.event.findMany({
      where: { runId, type: { notIn: QUIET_EVENT_TYPES } },
      select: { runId: true },
      distinct: ["runId"],
    }),
    db.externalEffect.findMany({ where: { runId }, select: { runId: true }, distinct: ["runId"] }),
  ]);
  const acting = new Set([...events, ...effects].map((row) => row.runId));
  const said = (message: { id: string; blocks: unknown }) => {
    const { blocks, intact } = readMessageBlocks(message);
    return {
      blocks,
      intact,
      textOnly: intact && blocks.every((block) => block.kind === "text"),
    };
  };
  const turns = asks.map((ask, index): RevisionTurn => {
    const next = asks[index - 1]?.seq ?? Number.POSITIVE_INFINITY;
    const own = runs.filter((run) => run.sourceMessageId === ask.id);
    return {
      message: { ...ask, ...said(ask) },
      runs: own.map((run) => ({
        id: run.id,
        taskPrompt: run.task.prompt,
        status: run.status,
        trigger: run.trigger,
        userId: run.userId,
        mirrored: run.messagingMirroredAt !== null,
      })),
      replies: after
        .filter((message) => message.seq > ask.seq && message.seq < next)
        .map(({ id, role, runId, blocks }) => ({
          id,
          role,
          runId,
          textOnly: said({ id, blocks }).textOnly,
        })),
      actions: own.filter((run) => acting.has(run.id)).length,
    };
  });
  const newest = turns[0];
  const lastMessageId = newest ? (newest.replies.at(-1)?.id ?? newest.message.id) : null;
  return { ...base, busy: busy > 0, turns, lastMessageId };
}

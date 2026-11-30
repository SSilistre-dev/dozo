import type { MessageBlock } from "@rakazo/contracts";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  isUniqueViolation,
  spaceTakesWork,
  storedMessageBlocks,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "@rakazo/db";
import type { HandoffBlock } from "./dozo-direct-handoff-chain.js";
import { dozoMarkReached } from "./dozo-token-marks.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import { runLeaseFor } from "./runs/assembly/run-messages.js";
import type { AttachmentBlock } from "./runs/tools/run-tools-files.js";

// Writing the handoff: the checks before it and the one transaction that commits it
// (see dozo-direct-handoff.ts).

type Db = PrismaClient | Prisma.TransactionClient;

type Handoff = { targetId: string; targetThreadId: string; deliveryKey: string };

/** Why the handoff cannot be written now, or that this call already wrote it. */
export async function refusal(
  db: Db,
  ctx: RunContext,
  handoff: Handoff,
): Promise<{ error: string } | { replayed: true } | undefined> {
  const { run } = ctx;
  if (!(await spaceTakesWork(db, run.spaceId))) return { error: "this Space is being deleted" };
  const already = await db.message.findUnique({
    where: {
      threadId_clientNonce: { threadId: handoff.targetThreadId, clientNonce: handoff.deliveryKey },
    },
    select: { id: true },
  });
  if (already) return { replayed: true };
  const active = await db.run.findFirst({
    where: {
      id: run.id,
      spaceId: run.spaceId,
      threadId: run.threadId,
      botId: run.botId,
      userId: run.userId,
      status: "running",
    },
    select: { id: true },
  });
  if (!active) return { error: "source run is no longer active" };
  const written = await db.message.findMany({
    where: { threadId: run.threadId, runId: run.id },
    select: { id: true, blocks: true },
  });
  if (written.some((m) => storedMessageBlocks(m).some((b) => b.kind === "handoff"))) {
    return { error: "this turn already handed the chat over" };
  }
  const target = await db.bot.findFirst({
    where: { id: handoff.targetId, spaceId: run.spaceId, userId: run.userId, archivedAt: null },
    select: { id: true },
  });
  if (!target) return { error: "that bot is no longer available" };
}

type Committed =
  | { error: string }
  | { replayed: true }
  | { runId: string; targetSeq: number; sourceSeq: number };

/**
 * One transaction: this bot's line and the handoff in its chat, the handoff in the next bot's,
 * and the next bot's queued run. The delivery key makes a retried call a replay.
 */
export async function commitHandoff(
  ctx: RunContext,
  input: Handoff & {
    block: HandoffBlock;
    line: string;
    files: AttachmentBlock[];
    taskPrompt: string;
  },
): Promise<Committed> {
  const { deps, run } = ctx;
  const { block, targetThreadId, deliveryKey } = input;
  try {
    return await withTransactionRetry(() =>
      deps.prisma.$transaction(async (tx): Promise<Committed> => {
        for (const threadId of [run.threadId, targetThreadId].sort()) {
          await tx.$queryRaw`SELECT id FROM threads WHERE id = ${threadId} FOR UPDATE`;
        }
        const refused = await refusal(tx, ctx, input);
        if (refused) return refused;
        // A handoff from a bot marked by a token's message marks the bot it reaches.
        await dozoMarkReached(tx, { run, targetBotId: block.toBotId });
        const lease = runLeaseFor(deps, run.id);
        const own = async (blocks: MessageBlock[]) => {
          const message = await createThreadMessageInTransaction(tx, {
            threadId: run.threadId,
            role: "bot",
            blocks,
            botId: run.botId,
            runId: run.id,
            lease,
          });
          return appendEventInTransaction(tx, {
            spaceId: run.spaceId,
            threadId: run.threadId,
            botId: run.botId,
            type: "thread.message.created",
            runId: run.id,
            lease,
            payload: { messageId: message.id, role: "bot", blocks },
          });
        };
        await own([{ kind: "text", text: input.line }]);
        const sourceEvent = await own([block]);
        // The next bot's own message, so the run it starts is not the user's; its history reads
        // the handoff as a line from the handing bot (the run-assembly-history rule).
        const blocks: MessageBlock[] = [block, ...input.files];
        const inbound = await createThreadMessageInTransaction(tx, {
          threadId: targetThreadId,
          role: "bot",
          blocks,
          botId: block.toBotId,
          clientNonce: deliveryKey,
        });
        const task = await tx.task.create({
          data: {
            spaceId: run.spaceId,
            botId: block.toBotId,
            threadId: targetThreadId,
            userId: run.userId,
            prompt: input.taskPrompt,
            status: "queued",
          },
        });
        const nextRun = await tx.run.create({
          data: {
            spaceId: run.spaceId,
            botId: block.toBotId,
            threadId: targetThreadId,
            taskId: task.id,
            userId: run.userId,
            status: "queued",
            trigger: "follow_up",
            sourceMessageId: inbound.id,
          },
          select: { id: true },
        });
        const targetEvent = await appendEventInTransaction(tx, {
          spaceId: run.spaceId,
          threadId: targetThreadId,
          botId: block.toBotId,
          type: "thread.message.created",
          payload: { messageId: inbound.id, role: "bot", blocks },
        });
        return { runId: nextRun.id, targetSeq: targetEvent.seq, sourceSeq: sourceEvent.seq };
      }, THREAD_LOCK_TRANSACTION_OPTIONS),
    );
  } catch (error) {
    // Two retries of one call can both miss the lookup; the loser hits the unique key.
    if (isUniqueViolation(error)) {
      const winner = await deps.prisma.message.findUnique({
        where: { threadId_clientNonce: { threadId: targetThreadId, clientNonce: deliveryKey } },
        select: { id: true },
      });
      if (winner) return { replayed: true };
    }
    throw error;
  }
}

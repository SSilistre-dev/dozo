// Undoing one change a review made: the notes put back, and the change marked undone.
import type { AdapterContext, BackgroundJob, JobPublisher } from "@rakazo/adapter-kit";
import type { DozoLearningChange } from "@rakazo/contracts";
import { DOZO_LEARNING_CHANGED_CODE, MEMORY_INDEX_PATH } from "@rakazo/contracts";
import { ClientError, retry } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import type { Db, DozoLearningMemory, LearningEvents } from "./dozo-learning-apply-notes.js";
import {
  LEARNING_WRITE_SETTLE_MS,
  learningChanged,
  MEMORY_SAVE_ATTEMPTS,
  newWriteTag,
  overtaken,
  readNotes,
  settleByRevision,
  settleLeftLearningWrites,
} from "./dozo-learning-apply-notes.js";
import { undoLearningEdit } from "./dozo-learning-apply-ops.js";
import {
  findLearningChange,
  markLearningUndoPending,
  settleLearningWrite,
} from "./dozo-learning-store.js";

/** The owner edited the line since: undoing would overwrite their words. */
export class DozoLearningChangedError extends ClientError {
  constructor() {
    super("CONFLICT", "This note was changed since it was learned.", DOZO_LEARNING_CHANGED_CODE);
  }
}

/** The job that settles an undo cut short, should its process stop. */
function learningSettleJob(botId: string, availableAt: Date): BackgroundJob {
  return {
    name: "memory.learning-review",
    payload: { botId, settleOnly: true },
    availableAt,
    replaceKey: `learning.settle:${botId}`,
  };
}

/**
 * Undoes one change of the caller's Space and marks it undone. The undo is recorded as pending
 * (with a job to settle it should this process stop) before the notes are written. A put-back
 * line may take the notes past their cap, as an owner's edit may. Undoing twice changes nothing
 * more; a change whose write is under way is answered as it is.
 */
export async function undoLearningChange(
  deps: {
    prisma: Db;
    memory: DozoLearningMemory;
    jobs: Pick<JobPublisher, "enqueueIn">;
    events?: LearningEvents;
  },
  actor: { spaceId: string; userId: string },
  changeId: string,
  checkBot: (botId: string) => Promise<unknown>,
): Promise<DozoLearningChange> {
  const found = await findLearningChange(deps.prisma, actor.spaceId, changeId);
  if (!found) throw new ClientError("NOT_FOUND", "This change no longer exists.");
  await checkBot(found.botId);
  const bot = { id: found.botId, spaceId: actor.spaceId };
  let change = found;
  if (found.pending) {
    // A write of it a crash cut short is settled first.
    await settleLeftLearningWrites(deps.prisma, bot, false);
    change = (await findLearningChange(deps.prisma, actor.spaceId, changeId)) ?? found;
  }
  const { botId: _botId, supersededBy, ownerEdited, pending, ...shown } = change;
  if (change.undoneAt) return shown;
  // A later change or the owner took its line over: the line is theirs.
  if (supersededBy || ownerEdited) throw new DozoLearningChangedError();
  if (pending) return shown;
  const tag = newWriteTag();
  const marked = await deps.prisma.$transaction(async (tx) => {
    if (!(await markLearningUndoPending(tx, changeId, tag))) return false;
    const settleAt = new Date(Date.now() + LEARNING_WRITE_SETTLE_MS + 60_000);
    await deps.jobs.enqueueIn(tx, learningSettleJob(bot.id, settleAt));
    return true;
  });
  if (!marked) return shown;
  const context: AdapterContext = {
    operationId: `learning-undo:${changeId}`,
    traceId: `learning-undo:${changeId}`,
    ...actor,
    botId: bot.id,
    signal: new AbortController().signal,
  };
  try {
    await retry(
      async () => {
        const notes = await readNotes(deps.memory, bot.id, context);
        const next = undoLearningEdit(notes.content, change);
        if (next === null) throw new DozoLearningChangedError();
        if (next === notes.content) return;
        await deps.memory.commit(
          {
            scope: "bot",
            botId: bot.id,
            path: MEMORY_INDEX_PATH,
            content: next,
            expectedRevision: notes.revision,
            sourceRunId: tag,
          },
          context,
        );
      },
      { attempts: MEMORY_SAVE_ATTEMPTS, retryable: overtaken, delayMs: 0 },
    );
  } catch (error) {
    await bestEffort("settle a learning undo", settleByRevision(deps.prisma, bot, tag));
    throw error;
  }
  await settleLearningWrite(deps.prisma, tag, true);
  // Only the bot's owner undoes (checkBot): theirs is the topic.
  await learningChanged(deps.events, actor.userId);
  return { ...shown, undoneAt: new Date().toISOString() };
}

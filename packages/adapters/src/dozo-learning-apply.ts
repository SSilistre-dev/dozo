import type { AdapterContext } from "@rakazo/adapter-kit";
import { MEMORY_INDEX_PATH } from "@rakazo/contracts";
import { retry } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import type { Bot, Db, DozoLearningMemory } from "./dozo-learning-apply-notes.js";
import {
  MEMORY_SAVE_ATTEMPTS,
  newWriteTag,
  overtaken,
  readNotes,
  settleByRevision,
} from "./dozo-learning-apply-notes.js";
import type { LearningOp } from "./dozo-learning-apply-ops.js";
import { applyLearningOps, countOf, linesOf } from "./dozo-learning-apply-ops.js";
import type { LearningChangeInput } from "./dozo-learning-store.js";
import {
  learnedLines,
  markLearningLinesOwnerEdited,
  saveLearningChanges,
  settleLearningWrite,
} from "./dozo-learning-store.js";

// What a review's answer may change in the bot's notes, how a change and its undo are written
// so the notes and the list of changes never disagree, and the owner's own edits.

export type { DozoLearningMemory, LearningEvents } from "./dozo-learning-apply-notes.js";
export {
  LEARNING_WRITE_SETTLE_MS,
  learningChanged,
  learningWriteLanded,
  settleLeftLearningWrites,
} from "./dozo-learning-apply-notes.js";
export type { LearningOp, LearningSkillSuggestion } from "./dozo-learning-apply-ops.js";
export {
  applyLearningOps,
  learningNoteKey,
  linesOf,
  parseLearningAnswer,
  parseLearningReply,
  undoLearningEdit,
} from "./dozo-learning-apply-ops.js";
export { DozoLearningChangedError, undoLearningChange } from "./dozo-learning-apply-undo.js";

/**
 * Writes the notes under `tag`, after the changes it makes were recorded as pending, and settles
 * them by the outcome: a write that failed may still have landed, which its revision tells.
 */
async function commitTagged(
  deps: { prisma: Db; memory: DozoLearningMemory },
  bot: Bot,
  context: AdapterContext,
  write: { content: string; revision: number },
  tag: string,
) {
  try {
    await deps.memory.commit(
      {
        scope: "bot",
        botId: bot.id,
        path: MEMORY_INDEX_PATH,
        content: write.content,
        expectedRevision: write.revision,
        sourceRunId: tag,
      },
      context,
    );
  } catch (error) {
    // Left pending when this fails too: the next review or settle job reads the revision.
    await bestEffort("settle a learning write", settleByRevision(deps.prisma, bot, tag));
    throw error;
  }
}

/**
 * Applies a review's answer to the notes as they are now. Its changes are recorded as pending
 * before the notes are written and settled after, so a learned line is always listed; reading
 * again when another write got in first.
 */
export function saveLearnedNotes(
  deps: { prisma: Db; memory: DozoLearningMemory },
  bot: Bot,
  context: AdapterContext,
  answer: {
    ops: LearningOp[];
    labels: ReadonlyMap<string, string>;
    rejected: ReadonlySet<string>;
    source: { threadId: string | null; messageId: string | null };
  },
): Promise<LearningChangeInput[]> {
  return retry(
    async () => {
      const notes = await readNotes(deps.memory, bot.id, context);
      const edit = applyLearningOps(notes.content, answer.ops, answer.labels, answer.rejected);
      if (!edit.applied.length) return [];
      const tag = newWriteTag();
      await saveLearningChanges(deps.prisma, bot, answer.source, edit.applied, tag);
      await commitTagged(
        deps,
        bot,
        context,
        { content: edit.content, revision: notes.revision },
        tag,
      );
      await settleLearningWrite(deps.prisma, tag, true);
      return edit.applied;
    },
    { attempts: MEMORY_SAVE_ATTEMPTS, retryable: overtaken, delayMs: 0 },
  );
}

/**
 * After the owner saved the bot's MEMORY.md in the memory panel: every learned line they changed
 * or removed there (fewer lines read as it than before) becomes theirs, so no review edits it
 * again or writes it back. Never fails the save.
 */
export async function dozoOwnerEditedNotes(
  prisma: Db,
  document: { scope: string; path: string; botId: string | null; content: string },
  saved: string,
): Promise<void> {
  const { botId } = document;
  if (document.scope !== "bot" || document.path !== MEMORY_INDEX_PATH || !botId) return;
  await bestEffort(
    "mark learned lines the owner edited",
    (async () => {
      const before = linesOf(document.content);
      const after = linesOf(saved);
      const lost = (await learnedLines(prisma, botId)).filter(
        (learned) => countOf(after, learned.after) < countOf(before, learned.after),
      );
      await markLearningLinesOwnerEdited(
        prisma,
        lost.map((learned) => learned.id),
      );
    })(),
  );
}

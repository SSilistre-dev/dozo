import type { AgentRuntime, BackgroundJob, JobPublisher } from "@rakazo/adapter-kit";
import { RetryJobLaterError } from "@rakazo/adapter-kit";
import { MEMORY_INDEX_PATH } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { LeaseHeldError, runAsSystem, runAsTenant, withLease } from "@rakazo/db";
import type { DozoLearningMemory } from "./dozo-learning-apply.js";
import {
  learningChanged,
  linesOf,
  parseLearningReply,
  saveLearnedNotes,
  settleLeftLearningWrites,
} from "./dozo-learning-apply.js";
import { learningReviewPrompt } from "./dozo-learning-review.prompt.js";
import type { Bot, LearningReviewDeps } from "./dozo-learning-review-config.js";
import {
  LEARNING_REVIEW_MAX_ATTEMPTS,
  LEARNING_REVIEW_MIN_TURNS,
} from "./dozo-learning-review-config.js";
import { askReviewModel } from "./dozo-learning-review-model.js";
import { learningTranscript } from "./dozo-learning-review-transcript.js";
import { knownSkillNames, suggestLearnedSkill } from "./dozo-learning-skill.js";
import type { LearningTurn } from "./dozo-learning-store.js";
import {
  consumeLearningTurns,
  dropLearningTurns,
  learnedLines,
  learningMode,
  pendingLearningTurns,
  rejectedLearningLines,
  rejectedLearningSkills,
} from "./dozo-learning-store.js";
import { onlyOwnerReads } from "./dozo-phone.js";
import type { RunRedactionDeps } from "./dozo-run-redactions.js";
import { loadRunRedactions } from "./dozo-run-redactions.js";

export type { LearningReviewDeps } from "./dozo-learning-review-config.js";
export {
  LEARNING_IDLE_MS,
  LEARNING_REVIEW_BACKUP_MS,
  LEARNING_REVIEW_BATCH,
  LEARNING_REVIEW_MAX_ATTEMPTS,
  LEARNING_REVIEW_MIN_TURNS,
  LEARNING_REVIEW_TIMEOUT_MS,
} from "./dozo-learning-review-config.js";
export {
  LEARNING_OWNER_MESSAGE_MAX_CHARS,
  learningTranscript,
} from "./dozo-learning-review-transcript.js";

/** A job that finds another process reviewing the bot looks again this much later. */
const HELD_RETRY_MS = 2 * 60_000;
/** The most waiting turns one review reads; older ones are dropped with them. */
const TURNS_READ = 100;
/** The latest lines the owner turned down that the model is told not to suggest again. */
const REJECTED_SHOWN = 20;
const LEASE_TTL_MS = 60_000;

/**
 * Whether the bot may learn: nobody but its owner is a member or guest of its Space, the rule the
 * phone tools follow. A Space's members read its bots' notes and chats.
 */
export function learningAvailable(
  prisma: Pick<PrismaClient, "spaceMember">,
  bot: { spaceId: string; userId: string },
): Promise<boolean> {
  return onlyOwnerReads(prisma, { spaceId: bot.spaceId }, bot.userId);
}

export const learningReviewJobKey = (botId: string) => `learning.review:${botId}`;

/** The bot's one review job: the backup of a review under way, or the wait for a pause. */
export function learningReviewJob(botId: string, availableAt: Date): BackgroundJob {
  return {
    name: "memory.learning-review",
    payload: { botId },
    availableAt,
    replaceKey: learningReviewJobKey(botId),
    maxAttempts: LEARNING_REVIEW_MAX_ATTEMPTS,
  };
}

/** The values the turns' runs hid, loaded as a run loads them (loadRunRedactions). */
async function hiddenValues(deps: LearningReviewDeps, bot: Bot, turns: LearningTurn[]) {
  const scope = { userId: bot.userId, spaceId: bot.spaceId, botId: bot.id };
  const runIds = [...new Set(turns.map((turn) => turn.runId))];
  const { commands, saved } = await loadRunRedactions(deps, scope, runIds);
  return [...commands.redactions, ...saved];
}

/** The review's own lines in the notes, newest change first, each once, with short ids. */
async function ownLines(prisma: PrismaClient, botId: string, content: string) {
  const lines = new Set(linesOf(content));
  const own = new Map<string, string>();
  const seen = new Set<string>();
  for (const learned of await learnedLines(prisma, botId)) {
    if (!lines.has(learned.after) || seen.has(learned.after)) continue;
    seen.add(learned.after);
    own.set(`n${own.size + 1}`, learned.after);
  }
  return own;
}

const memoryContext = (bot: Bot, signal: AbortSignal) => ({
  operationId: `learning:${bot.id}`,
  traceId: `learning:${bot.id}`,
  spaceId: bot.spaceId,
  userId: bot.userId,
  botId: bot.id,
  signal,
});

async function review(deps: LearningReviewDeps, bot: Bot, signal: AbortSignal): Promise<void> {
  // Holding the bot's lease: a review's write left pending was cut short.
  await settleLeftLearningWrites(deps.prisma, bot, true);
  const turns = await pendingLearningTurns(deps.prisma, bot.id, TURNS_READ);
  const first = turns[0];
  const newest = turns.at(-1);
  if (!first || !newest || turns.length < LEARNING_REVIEW_MIN_TURNS) return;
  // Another member or a guest joined: their Space's notes are not learned from the owner's chat.
  if (!(await learningAvailable(deps.prisma, bot))) return dropLearningTurns(deps.prisma, bot.id);
  const transcript = await learningTranscript(
    deps.prisma,
    bot.userId,
    turns,
    await hiddenValues(deps, bot, turns),
  );
  if (!transcript.length) return consumeLearningTurns(deps.prisma, bot.id, turns);
  const context = memoryContext(bot, signal);
  const [notes] = (
    await deps.memory.read({ scope: "bot", botId: bot.id, path: MEMORY_INDEX_PATH }, context)
  ).documents;
  const content = notes?.content ?? "";
  const [own, rejected, skills, rejectedSkills] = await Promise.all([
    ownLines(deps.prisma, bot.id, content),
    rejectedLearningLines(deps.prisma, bot.id),
    knownSkillNames(deps.prisma, bot),
    rejectedLearningSkills(deps.prisma, bot.id),
  ]);
  const yours = new Set(own.values());
  const prompt = learningReviewPrompt({
    transcript,
    yours: [...own].map(([id, text]) => ({ id, text })),
    owners: linesOf(content).filter((line) => line.trim() && !yours.has(line)),
    rejected: rejected.slice(0, REJECTED_SHOWN),
    skills,
    rejectedSkills: rejectedSkills.slice(0, REJECTED_SHOWN),
  });
  // A failed call keeps the turns: the job tries again.
  const answer = await askReviewModel(deps, bot, `learning:${bot.id}:${first.id}`, prompt, signal);
  // Nothing asked (no model that can answer, no review left today): the turns wait.
  if (answer === null) return;
  // Read again: the owner may have changed it while the model answered.
  const mode = await learningMode(deps.prisma, bot.id);
  // Turned off meanwhile: nothing is learned from these turns.
  if (mode === "off") return consumeLearningTurns(deps.prisma, bot.id, turns);
  // Another member or a guest joined while it answered: as above, the turns are dropped.
  if (!(await learningAvailable(deps.prisma, bot))) return dropLearningTurns(deps.prisma, bot.id);
  const reply = parseLearningReply(answer, new Set(own.keys()));
  // Only Auto writes notes; in Ask they are not even offered.
  if (mode === "auto" && reply?.ops.length) {
    const applied = await saveLearnedNotes(deps, bot, context, {
      ops: reply.ops,
      labels: own,
      rejected: new Set(rejected),
      source: { threadId: newest.threadId, messageId: newest.messageId },
    });
    if (applied.length) await learningChanged(deps.events, bot.userId);
  }
  // A skill joins what the bot follows: in every mode it waits for the owner's Save.
  if (reply?.skill) {
    await suggestLearnedSkill(deps, bot, reply.skill);
  }
  // An answer that broke the contract is not asked again for the same turns.
  await consumeLearningTurns(deps.prisma, bot.id, turns);
}

/**
 * Reviews the bot's waiting turns once, when its owner has learning on (Ask or Auto). One review
 * per bot runs at a time across processes: while another holds the bot, this one leaves the turns
 * to it and answers "held". Runs in the bot owner's tenant context.
 */
export async function reviewLearning(
  deps: LearningReviewDeps,
  botId: string,
): Promise<"held" | undefined> {
  const bot = await deps.prisma.bot.findFirst({
    where: { id: botId },
    select: { id: true, spaceId: true, userId: true, allSkills: true, allowedSkillIds: true },
  });
  if (!bot || (await learningMode(deps.prisma, botId)) === "off") return;
  try {
    await withLease(deps.prisma, `dozo-learning:${botId}`, { ttlMs: LEASE_TTL_MS }, (lease) =>
      review(deps, bot, lease.signal),
    );
  } catch (error) {
    if (!(error instanceof LeaseHeldError)) throw error;
    return "held";
  }
  return undefined;
}

/**
 * The job that runs a review (the backup of one under way, or the one after a pause), or only
 * settles an undo cut short (`settleOnly`).
 */
export function dozoLearningReviewJob(
  deps: RunRedactionDeps & {
    runtime: AgentRuntime;
    jobs: JobPublisher;
    events: LearningReviewDeps["events"];
    /** The bot notes' store; a worker built without one cannot review (the job fails). */
    memory?: DozoLearningMemory;
    executor: Pick<LearningReviewDeps, "resolveModel" | "resolveConnectedModel">;
  },
) {
  return async ({ botId, settleOnly }: { botId: string; settleOnly?: boolean }) => {
    const { memory } = deps;
    if (!memory) throw new Error("A learning review needs the memory store.");
    const owner = await runAsSystem("find the bot a learning review is for", () =>
      deps.prisma.bot.findUnique({ where: { id: botId }, select: { spaceId: true, userId: true } }),
    );
    if (!owner) return;
    const outcome = await runAsTenant(owner, async () => {
      await settleLeftLearningWrites(deps.prisma, { id: botId, spaceId: owner.spaceId }, false);
      if (settleOnly) return undefined;
      return reviewLearning(
        {
          prisma: deps.prisma,
          runtime: deps.runtime,
          memory,
          secretStore: deps.secretStore,
          paymentWallet: deps.paymentWallet,
          resolveModel: deps.executor.resolveModel,
          resolveConnectedModel: deps.executor.resolveConnectedModel,
          events: deps.events,
        },
        botId,
      );
    });
    // The review under way may still fail and leave the turns: look again once it is over.
    if (outcome === "held") throw new RetryJobLaterError(HELD_RETRY_MS);
  };
}

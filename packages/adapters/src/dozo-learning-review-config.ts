import type { AgentRunRequest, AgentRuntime } from "@rakazo/adapter-kit";
import type { BotSkillScope } from "@rakazo/core";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import type { CompactionModelSources } from "./dozo-compaction-model.js";
import type { DozoLearningMemory, LearningEvents } from "./dozo-learning-apply.js";
import type { RunRedactionDeps } from "./dozo-run-redactions.js";

// What a learning review is limited by and set up with (see dozo-learning-review.ts).

/** A review starts at once when this many of the owner's turns wait. */
export const LEARNING_REVIEW_BATCH = 10;
/** Fewer wait for a pause this long after the owner's last turn. */
export const LEARNING_IDLE_MS = 15 * 60_000;
/** Fewer than this many waiting turns are not worth a model call: they wait for more. */
export const LEARNING_REVIEW_MIN_TURNS = 3;
/** One review's model call may take this long. */
export const LEARNING_REVIEW_TIMEOUT_MS = 90_000;
/**
 * A review started at once has a backup job due once its attempt is surely over: the role
 * model's call, the bot's own model after it fails, then reading and saving.
 */
export const LEARNING_REVIEW_BACKUP_MS = 2 * LEARNING_REVIEW_TIMEOUT_MS + 3 * 60_000;
/**
 * Tries of the review job, its queue's backoff between them: a model that keeps failing stops
 * being asked, and the turns wait for the owner's next one.
 */
export const LEARNING_REVIEW_MAX_ATTEMPTS = 4;

export type Bot = BotSkillScope & { id: string; spaceId: string; userId: string };
type Model = AgentRunRequest["model"];

export type LearningReviewDeps = RunRedactionDeps & {
  prisma: PrismaClient;
  runtime: AgentRuntime;
  memory: DozoLearningMemory;
  /** The bot's own model, which a review falls back to as compaction does. */
  resolveModel: (scope: { userId: string; spaceId: string; botId?: string }) => Promise<Model>;
  resolveConnectedModel: CompactionModelSources["resolveConnectedModel"];
  /**
   * Tells the owner's apps that the notes changed (learningChanged), and publishes a suggested
   * skill's card in the bot's chat.
   */
  events: LearningEvents & Pick<ThreadEvents, "notify">;
};

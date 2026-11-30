import type { AgentRuntimeEvent } from "@rakazo/adapter-kit";
import { deadlineSignal } from "@rakazo/core";
import { recordUsage } from "@rakazo/db";
import { compactWithRoleModel } from "./dozo-compaction-model.js";
import { learningReviewInstructions } from "./dozo-learning-review.prompt.js";
import type { Bot, LearningReviewDeps } from "./dozo-learning-review-config.js";
import { LEARNING_REVIEW_TIMEOUT_MS } from "./dozo-learning-review-config.js";
import { takeLearningReview } from "./dozo-learning-store.js";
import { HostedModelCreditsRequiredError } from "./models/credits/model-credit-observer.js";

// The one model call of a review (see dozo-learning-review.ts).

type UsageEvent = Extract<AgentRuntimeEvent, { type: "usage" }>;

/**
 * The runtime's own failure text, as compaction reads it: a transient error, tried again. It
 * depends on the runtime's wording (pi-runtime-errors.ts).
 */
const RUNTIME_FAILURE = /^(?:I hit a problem:|Unknown model )/i;

/**
 * One tool-less call on the member's compaction role model, falling back to the bot's own model
 * as compaction does, and only while the bot has a review of the day left. Usage is recorded as
 * setup under the bot. A failed call, the runtime's own failure text and an empty answer throw, so
 * the turns wait for another try. Null without a call: no model that can answer (none connected,
 * or the hosted one without credits) or no review left today; the turns wait.
 */
export async function askReviewModel(
  deps: LearningReviewDeps,
  bot: Bot,
  operationId: string,
  prompt: string,
  signal: AbortSignal,
): Promise<string | null> {
  const scope = { userId: bot.userId, spaceId: bot.spaceId, botId: bot.id };
  const record = async (event: UsageEvent) => {
    await recordUsage(deps.prisma, event, { ...scope, operationId, operationKind: "setup" });
  };
  let answer: string | null = null;
  let counted = false;
  try {
    await compactWithRoleModel(deps.prisma, deps, async (resolveModel) => {
      const model = await (resolveModel ?? deps.resolveModel)(scope);
      answer = null;
      if (!deps.runtime.describe().capabilities.compaction || model.provider === "scripted") return;
      if (!counted && !(await takeLearningReview(deps.prisma, bot))) return;
      counted = true;
      let text = "";
      let failed = false;
      for await (const event of deps.runtime.run(
        {
          botId: bot.id,
          threadId: operationId,
          runId: operationId,
          usageOperationKind: "setup",
          onUsage: record,
          prompt,
          instructions: learningReviewInstructions(),
          history: [],
          tools: [],
          model: { ...model, thinkingLevel: "off" },
          allowSilentEmpty: true,
        },
        {
          operationId,
          traceId: operationId,
          ...scope,
          signal: deadlineSignal(LEARNING_REVIEW_TIMEOUT_MS, signal),
        },
      )) {
        if (event.type === "usage" && !event.accounted) await record(event);
        if (event.type === "text" && RUNTIME_FAILURE.test(event.text.trim())) failed = true;
        if (event.type === "done" && event.text) text = event.text.trim();
      }
      if (failed || RUNTIME_FAILURE.test(text))
        throw new Error("learning review model call failed");
      if (!text) throw new Error("learning review model answered nothing");
      answer = text;
    });
  } catch (error) {
    // The check every hosted model call makes: without credits nothing is asked, nor again.
    if (error instanceof HostedModelCreditsRequiredError) return null;
    throw error;
  }
  return answer;
}

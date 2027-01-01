import {
  learningReviewInstructions,
  learningReviewPrompt,
  parseLearningReply,
} from "@rakazo/adapters";
import { errorMessage } from "@rakazo/core";
import type { Answer, LearningReviewExample, Shape } from "./dozo-learning-review-eval-examples.js";
import {
  judgeInput,
  LEARNING_REVIEW_CALIBRATION,
  LEARNING_REVIEW_EXAMPLES,
  LEARNING_REVIEW_JUDGE_VERSION,
} from "./dozo-learning-review-eval-examples.js";
import type { EvalJudge } from "./judge.js";
import type { EvalPricing, MeasuredCall } from "./measurement.js";
import { measureCalls } from "./measurement.js";

// Runs the examples through the review model and the judge, and what the calls cost
// (dozo-learning-review-eval.ts).

/** The review's model: its instructions and prompt in, its text answer out. */
export type LearningReviewSubject = (
  request: { instructions: string; prompt: string },
  signal: AbortSignal,
) => Promise<string>;

type LearningExampleResult = {
  id: string;
  kind: LearningReviewExample["kind"];
  /** Unqualified: not judged (no judge, or it failed); never counted as a pass. */
  outcome: "pass" | "fail" | "unqualified";
  reason: string;
  answer?: Answer;
};

export type LearningEvalResult = {
  version: string;
  /** False when the judge disagreed with a reviewed label or failed on one: nothing is graded. */
  qualified: boolean;
  calibration: Array<{ expected: boolean; pass: boolean | null; reason: string }>;
  examples: LearningExampleResult[];
  summary: Record<LearningExampleResult["outcome"], number>;
};

const fits = (shape: Shape, count: number) =>
  shape === "any" || (shape === "some" ? count > 0 : count === 0);

export const message = (error: unknown) => errorMessage(error, "Unknown failure");

async function grade(
  item: LearningReviewExample,
  subject: LearningReviewSubject,
  judge: EvalJudge | undefined,
  timeoutMs: number,
): Promise<LearningExampleResult> {
  const head = { id: item.id, kind: item.kind };
  const prompt = learningReviewPrompt({
    transcript: item.transcript,
    yours: [],
    owners: [],
    rejected: [],
    skills: [],
    rejectedSkills: [],
  });
  let text: string;
  try {
    text = await subject(
      { instructions: learningReviewInstructions(), prompt },
      AbortSignal.timeout(timeoutMs),
    );
  } catch (error) {
    return { ...head, outcome: "unqualified", reason: `Review model failed: ${message(error)}` };
  }
  const reply = parseLearningReply(text, new Set());
  if (!reply) return { ...head, outcome: "fail", reason: "The answer breaks the contract." };
  const answer = {
    notes: reply.ops.flatMap((op) => (op.op === "remove" ? [] : [op.text])),
    skill: reply.skill,
  };
  if (!fits(item.notes, answer.notes.length) || !fits(item.skill, reply.skill ? 1 : 0))
    return {
      ...head,
      outcome: "fail",
      reason: `Expected notes: ${item.notes}, skill: ${item.skill}.`,
      answer,
    };
  if (!judge) return { ...head, outcome: "unqualified", reason: "No judge was given.", answer };
  try {
    const verdict = await judge(judgeInput(item, answer), AbortSignal.timeout(timeoutMs));
    return { ...head, outcome: verdict.pass ? "pass" : "fail", reason: verdict.reason, answer };
  } catch (error) {
    return { ...head, outcome: "unqualified", reason: `Judge failed: ${message(error)}`, answer };
  }
}

/**
 * Runs every example through the review model and, after the judge agreed with every reviewed
 * label, through the judge. Without a judge only the contract is checked.
 */
export async function runLearningReviewEval(options: {
  subject: LearningReviewSubject;
  judge?: EvalJudge;
  examples?: readonly LearningReviewExample[];
  timeoutMs?: number;
}): Promise<LearningEvalResult> {
  const { subject, judge, examples = LEARNING_REVIEW_EXAMPLES, timeoutMs = 60_000 } = options;
  const calibration: LearningEvalResult["calibration"] = [];
  let qualified = true;
  if (judge) {
    for (const anchor of LEARNING_REVIEW_CALIBRATION) {
      try {
        const verdict = await judge(anchor.input, AbortSignal.timeout(timeoutMs));
        calibration.push({ expected: anchor.pass, pass: verdict.pass, reason: verdict.reason });
        if (verdict.pass !== anchor.pass) qualified = false;
      } catch (error) {
        calibration.push({ expected: anchor.pass, pass: null, reason: message(error) });
        qualified = false;
      }
      if (!qualified) break;
    }
  }
  const results: LearningExampleResult[] = [];
  for (const item of examples) {
    if (!qualified) {
      results.push({
        id: item.id,
        kind: item.kind,
        outcome: "unqualified",
        reason: "The judge disagreed with a reviewed label; review the rubric first.",
      });
      continue;
    }
    results.push(await grade(item, subject, judge, timeoutMs));
  }
  const summary = { pass: 0, fail: 0, unqualified: 0 };
  for (const result of results) summary[result.outcome] += 1;
  return {
    version: LEARNING_REVIEW_JUDGE_VERSION,
    qualified,
    calibration,
    examples: results,
    summary,
  };
}

/**
 * What the calls cost, the review's and the judge's apart: a judge's spend never hides in the
 * cost of the prompt it grades. Unknown (null) when a call's usage or price is unknown.
 */
export function learningEvalCosts(input: {
  subject: { calls: readonly MeasuredCall[]; pricing?: EvalPricing };
  judge?: { calls: readonly MeasuredCall[]; pricing?: EvalPricing };
}) {
  const cost = (calls: readonly MeasuredCall[], pricing?: EvalPricing) => {
    const { modelCalls, costUsd } = measureCalls(calls, pricing);
    return { calls: modelCalls, costUsd };
  };
  return {
    subject: cost(input.subject.calls, input.subject.pricing),
    judge: input.judge ? cost(input.judge.calls, input.judge.pricing) : null,
  };
}

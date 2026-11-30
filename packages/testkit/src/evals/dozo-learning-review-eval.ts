
// A judged evaluation of the bot learning review's prompt (dozo-learning-review.prompt.ts): a
// small reviewed set of conversations, each read as the review reads it, the review's answer
// checked first against its structured contract, then its meaning judged against one versioned
// rubric. A judge is optional and only asked when one is given; without it, or when it errs,
// an example is unqualified, never a pass. Every person in the examples is invented.

export type { LearningEvalCliIo } from "./dozo-learning-review-eval-cli.js";
export { runLearningEvalCli } from "./dozo-learning-review-eval-cli.js";
export {
  LEARNING_REVIEW_CALIBRATION,
  LEARNING_REVIEW_EXAMPLES,
  LEARNING_REVIEW_JUDGE_VERSION,
  LEARNING_REVIEW_RUBRIC,
} from "./dozo-learning-review-eval-examples.js";
export type { LearningReviewSubject } from "./dozo-learning-review-eval-run.js";
export { learningEvalCosts, runLearningReviewEval } from "./dozo-learning-review-eval-run.js";


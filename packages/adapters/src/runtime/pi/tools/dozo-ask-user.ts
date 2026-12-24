import type { DozoAskQuestion } from "@rakazo/core";

/** How many questions one card carries, the first included. */
const DOZO_ASK_USER_MAX_QUESTIONS = 4;

/**
 * ask_user's arguments past upstream's one single-choice question. Passed through as sent, so the
 * schema rejects a wrong shape instead of this coercing it into a valid one.
 */
export function dozoAskUserArguments(raw: Record<string, unknown>) {
  return {
    ...(raw.multiSelect !== undefined ? { multiSelect: raw.multiSelect } : {}),
    ...(raw.moreQuestions !== undefined ? { moreQuestions: raw.moreQuestions } : {}),
  };
}

/**
 * The card's questions when it asks more than one single-choice question, the first being the
 * call's own `question` and `options` (multi-select by upstream's `multiple` too); undefined for the
 * one question upstream's card already shows. Throws what the model must fix.
 */
export function dozoAskUserQuestions(
  args: Record<string, unknown>,
  options: string[],
): DozoAskQuestion[] | undefined {
  const more = Array.isArray(args.moreQuestions) ? args.moreQuestions : [];
  if (more.length === 0 && args.multiSelect !== true) return undefined;
  if (more.length > DOZO_ASK_USER_MAX_QUESTIONS - 1)
    throw new Error(`ask_user takes at most ${DOZO_ASK_USER_MAX_QUESTIONS - 1} moreQuestions`);
  const questions = [
    {
      question: args.question,
      options,
      multiSelect: args.multiSelect === true || args.multiple === true,
    },
    ...more.map((entry) => (entry && typeof entry === "object" ? entry : {})),
  ].map((entry: Record<string, unknown>) => {
    const text = typeof entry.question === "string" ? entry.question.trim() : "";
    const labels = Array.isArray(entry.options)
      ? entry.options.map((option) => String(option).trim())
      : [];
    if (
      !text ||
      text.length > 240 ||
      labels.length < 2 ||
      labels.length > 4 ||
      labels.some((label) => label.length === 0 || label.length > 80) ||
      new Set(labels).size !== labels.length
    )
      throw new Error(
        "each ask_user question needs its text and two to four unique, non-empty options",
      );
    return {
      text,
      actions: labels.map((label, index) => ({ id: `choice-${index + 1}`, label })),
      ...(entry.multiSelect === true ? { multiSelect: true as const } : {}),
    };
  });
  if (new Set(questions.map((question) => question.text)).size !== questions.length)
    throw new Error("ask_user questions must differ from each other");
  return questions;
}

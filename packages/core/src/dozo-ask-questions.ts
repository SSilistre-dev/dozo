import type { MessageBlock } from "@rakazo/contracts";

type AskBlock = Extract<MessageBlock, { kind: "ask" }>;
export type DozoAskQuestion = NonNullable<AskBlock["questions"]>[number];

/** The card's questions; a card stored before several questions is its one question. */
export function dozoAskQuestions(block: AskBlock): DozoAskQuestion[] {
  return block.questions?.length
    ? block.questions
    : [{ text: block.text, actions: block.actions ?? [] }];
}

/** A card one tap cannot answer: several questions, or one that takes several options. */
export function dozoIsQuestionsCard(block: AskBlock): boolean {
  const questions = block.questions ?? [];
  return questions.length > 1 || questions.some((question) => question.multiSelect);
}

/** The options picked per question after one tap: a single-choice question keeps only the last. */
export function dozoAskToggle(
  picked: readonly (readonly string[])[],
  question: number,
  id: string,
  multiSelect: boolean,
): string[][] {
  return picked.map((ids, index) =>
    index !== question
      ? [...ids]
      : ids.includes(id)
        ? ids.filter((value) => value !== id)
        : multiSelect
          ? [...ids, id]
          : [id],
  );
}

const SEPARATOR = " → ";
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const chosenLabels = (question: DozoAskQuestion, ids: readonly string[]) =>
  question.actions
    .filter((action) => ids.includes(action.id))
    .map((action) => oneLine(action.label))
    .join(", ");

/**
 * The answer the bot receives: one line per question, the question then the options chosen for it,
 * in the order the card lists them.
 */
export function dozoAskAnswerText(
  questions: readonly DozoAskQuestion[],
  chosen: readonly (readonly string[])[],
): string {
  return questions
    .map(
      (question, index) =>
        `${oneLine(question.text)}${SEPARATOR}${chosenLabels(question, chosen[index] ?? [])}`,
    )
    .join("\n");
}

/**
 * The option ids an answer chose, per question, read back from `dozoAskAnswerText`. Undefined when
 * the answer is something else, such as a reply the person typed.
 */
export function dozoAskChosen(
  questions: readonly DozoAskQuestion[],
  answer: string | undefined,
): string[][] | undefined {
  const lines = answer?.split("\n") ?? [];
  if (lines.length !== questions.length) return undefined;
  const chosen: string[][] = [];
  for (const [index, question] of questions.entries()) {
    const prefix = `${oneLine(question.text)}${SEPARATOR}`;
    const line = lines[index]!;
    if (!line.startsWith(prefix)) return undefined;
    const rest = line.slice(prefix.length);
    // At most four options, so every subset is tried: labels may hold commas themselves.
    const ids = question.actions.map((action) => action.id);
    const match = subsets(ids).find(
      (subset) => subset.length > 0 && chosenLabels(question, subset) === rest,
    );
    if (!match) return undefined;
    chosen.push(match);
  }
  return chosen;
}

function subsets(ids: readonly string[]): string[][] {
  return ids.reduce<string[][]>(
    (all, id) => [...all, ...all.map((subset) => [...subset, id])],
    [[]],
  );
}

import type { MessageBlock } from "@rakazo/contracts";
import { dozoAskAnswerText, dozoAskChosen, dozoAskQuestions, dozoAskToggle } from "@rakazo/core";
import { createContext, use, useState } from "react";

type AskBlock = Extract<MessageBlock, { kind: "ask" }>;
export type DozoAskDraft = { picked: string[][]; sending?: boolean; sent?: string };
export type DozoAskBinding = {
  draft?: DozoAskDraft;
  owns: (picked: string[][]) => boolean;
  update: (change: (draft?: DozoAskDraft) => DozoAskDraft | undefined) => void;
};

/** Virtual rows can leave the screen mid-answer. Their transcript owns the drafts until resolved. */
export const DozoAskDrafts = createContext<ReadonlyMap<AskBlock, DozoAskBinding> | null>(null);

/** One answer for all questions. The server's answer takes precedence over a local receipt. */
export function useDozoAskQuestions(
  block: AskBlock,
  canAnswer: boolean,
  onAnswer: (answer: string) => Promise<void>,
  onFailed: (error: unknown) => void,
) {
  const questions = dozoAskQuestions(block);
  const [local, setLocal] = useState<DozoAskDraft>();
  const binding = use(DozoAskDrafts)?.get(block);
  const { draft, update } = binding ?? { draft: local, update: setLocal };
  const { picked = questions.map(() => []), sending = false, sent } = draft ?? {};
  const answered = block.status === "answered" || sent !== undefined;
  // A typed reply answers the card too, without choosing any of its options.
  const chosen = answered
    ? dozoAskChosen(questions, block.status === "answered" ? block.answer : sent)
    : undefined;
  const closed = answered || !canAnswer;
  const disabled = closed || sending;
  const ready = picked.every((ids) => ids.length > 0);

  function toggle(index: number, id: string) {
    if (disabled) return;
    const multi = Boolean(questions[index]?.multiSelect);
    update((now) => ({ picked: dozoAskToggle(now?.picked ?? picked, index, id, multi) }));
  }

  async function send() {
    if (disabled || !ready) return;
    const answer = dozoAskAnswerText(questions, picked);
    const pending = { picked, sending: true };
    update(() => pending);
    try {
      await onAnswer(answer);
      update((now) => (now === pending ? { picked, sent: answer } : now));
    } catch (error) {
      update((now) => (now === pending ? { picked } : now));
      if (!binding || binding.owns(picked)) onFailed(error);
    }
  }

  return { questions, picked, sending, answered, chosen, closed, disabled, ready, toggle, send };
}

import type { MessageBlock } from "@rakazo/contracts";
import { dozoAskAnswerText, dozoAskChosen, dozoAskQuestions, dozoAskToggle } from "@rakazo/core";
import { useState } from "react";

/** One answer for all questions. The server's answer takes precedence over a local receipt. */
export function useDozoAskQuestions(
  block: Extract<MessageBlock, { kind: "ask" }>,
  canAnswer: boolean,
  onAnswer: (answer: string) => Promise<void>,
  onFailed: (error: unknown) => void,
) {
  const questions = dozoAskQuestions(block);
  const [picked, setPicked] = useState<string[][]>(() => questions.map(() => []));
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string>();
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
    setPicked((now) => dozoAskToggle(now, index, id, multi));
  }

  async function send() {
    if (disabled || !ready) return;
    const answer = dozoAskAnswerText(questions, picked);
    setSending(true);
    try {
      await onAnswer(answer);
      setSent(answer);
    } catch (error) {
      onFailed(error);
    } finally {
      setSending(false);
    }
  }

  return { questions, picked, sending, answered, chosen, closed, disabled, ready, toggle, send };
}

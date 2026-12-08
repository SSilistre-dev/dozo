import { useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@rakazo/chat-ui/web";
import {
  askOptionLetter,
  dozoAskAnswerText,
  dozoAskChosen,
  dozoAskQuestions,
  dozoIsQuestionsCard,
} from "@rakazo/core";
import { Button, cn } from "@rakazo/ui-web";
import { useState } from "react";
import { errorText } from "../../lib/query/user-error";
import { BuiCard } from "../ai/primitives";
import type { AskCardProps } from "./AskCard";
import { AskCard as UpstreamAskCard } from "./AskCard";
import { OptionRow } from "./OptionRow";

/** Upstream's card, or the fork's for several questions or one that takes several options. */
export function AskCard(props: AskCardProps) {
  return dozoIsQuestionsCard(props.block) ? (
    <QuestionsCard {...props} />
  ) : (
    <UpstreamAskCard {...props} />
  );
}

/**
 * Every question stacked with its options, each tapped on or off, and one Send once each question
 * has an answer. The person can still type their own reply instead.
 */
function QuestionsCard({ block, canAnswer, onAnswer }: AskCardProps) {
  const { t } = useLingui();
  const questions = dozoAskQuestions(block);
  const [picked, setPicked] = useState<string[][]>(() => questions.map(() => []));
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string>();
  const [error, setError] = useState<string | null>(null);
  const answered = block.status === "answered" || sent !== undefined;
  // A typed reply answers the card too; then no option is marked.
  const chosen = answered
    ? dozoAskChosen(questions, block.status === "answered" ? block.answer : sent)
    : undefined;
  const closed = answered || !canAnswer;
  const ready = picked.every((ids) => ids.length > 0);

  function toggle(index: number, id: string, multiSelect: boolean) {
    setPicked((now) =>
      now.map((ids, at) =>
        at !== index
          ? ids
          : ids.includes(id)
            ? ids.filter((value) => value !== id)
            : multiSelect
              ? [...ids, id]
              : [id],
      ),
    );
  }

  async function send() {
    const answer = dozoAskAnswerText(questions, picked);
    setSending(true);
    setError(null);
    try {
      await onAnswer(answer);
      setSent(answer);
    } catch (err) {
      setError(errorText(err, t`Could not submit this answer`));
    } finally {
      setSending(false);
    }
  }

  return (
    <BuiCard data-testid="question-card" className="w-full min-w-0 max-w-xl px-5 py-4">
      {block.detail ? (
        <pre
          data-testid="ask-detail"
          className="mb-3 max-h-72 overflow-auto whitespace-pre-wrap break-words font-sans text-body-lg leading-[1.5] text-foreground"
        >
          {block.detail}
        </pre>
      ) : null}
      <div className="space-y-4">
        {questions.map((question, index) => {
          const ids = chosen?.[index] ?? picked[index] ?? [];
          return (
            <fieldset key={question.text} className="min-w-0">
              <legend
                className={cn(
                  "text-body-lg leading-[1.5] text-foreground",
                  closed && "text-foreground/55",
                )}
              >
                <ChatMarkdown>{question.text}</ChatMarkdown>
              </legend>
              <div className="mt-2.5 space-y-0.5">
                {question.actions.map((action, at) =>
                  // An answered question keeps only its choice; one closed without one keeps all.
                  chosen && !ids.includes(action.id) ? null : (
                    <OptionRow
                      key={action.id}
                      letter={askOptionLetter(at)}
                      selected={ids.includes(action.id)}
                      dimmed={closed && !chosen}
                      disabled={closed || sending}
                      onClick={() => toggle(index, action.id, Boolean(question.multiSelect))}
                    >
                      {action.label}
                    </OptionRow>
                  ),
                )}
              </div>
            </fieldset>
          );
        })}
      </div>
      {closed ? null : (
        <Button className="mt-3.5" disabled={!ready || sending} onClick={() => void send()}>
          {sending ? t`Sending…` : t`Send`}
        </Button>
      )}
      {error ? <p className="mt-3 text-body-sm text-destructive">{error}</p> : null}
    </BuiCard>
  );
}

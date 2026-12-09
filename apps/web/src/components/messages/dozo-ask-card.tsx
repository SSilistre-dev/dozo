import { useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@rakazo/chat-ui/web";
import {
  askOptionLetter,
  dozoAskAnswerText,
  dozoAskChosen,
  dozoAskQuestions,
  dozoAskToggle,
  dozoIsQuestionsCard,
} from "@rakazo/core";
import { Button, cn, toast } from "@rakazo/ui-web";
import { useState } from "react";
import { errorText } from "../../lib/query/user-error";
import { BuiCard } from "../ai/primitives";
import type { AskCardProps } from "./AskCard";
import { AskCard as UpstreamAskCard } from "./AskCard";
import { DozoBulkApprovalsTrigger } from "./dozo-bulk-approvals";
import { OptionRow } from "./OptionRow";

/**
 * Upstream's card, or the fork's for several questions or one that takes several options. The last
 * of several waiting approval cards also opens them together (dozo-bulk-approvals.tsx).
 */
export function AskCard(props: AskCardProps) {
  return dozoIsQuestionsCard(props.block) ? (
    <QuestionsCard {...props} />
  ) : (
    <>
      <UpstreamAskCard {...props} />
      <DozoBulkApprovalsTrigger approvalEffectId={props.block.approvalEffectId} />
    </>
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
  const answered = block.status === "answered" || sent !== undefined;
  // A typed reply answers the card too; then no option is marked.
  const chosen = answered
    ? dozoAskChosen(questions, block.status === "answered" ? block.answer : sent)
    : undefined;
  const closed = answered || !canAnswer;
  const ready = picked.every((ids) => ids.length > 0);

  async function send() {
    const answer = dozoAskAnswerText(questions, picked);
    setSending(true);
    try {
      await onAnswer(answer);
      setSent(answer);
    } catch (err) {
      toast.error(errorText(err, t`Could not submit this answer`));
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
          const ids = (chosen ?? picked)[index] ?? [];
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
                      onClick={() =>
                        setPicked((now) =>
                          dozoAskToggle(now, index, action.id, Boolean(question.multiSelect)),
                        )
                      }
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
    </BuiCard>
  );
}

import { dozoIsQuestionsCard } from "@rakazo/core";
import type { ComponentProps } from "react";
import type { MobileMessage } from "../../lib/api/mobile-types";
import { DozoAskQuestions } from "./dozo-ask-questions";
import { DozoHandoffMarker } from "./dozo-handoff-marker";
import { DozoSkillDraftCard } from "./dozo-skill-draft-card";

export { DozoTokenMark } from "./dozo-token-mark";

type SkillDraft = ComponentProps<typeof DozoSkillDraftCard>["block"];

/** A skill draft among a message's other cards. */
export function dozoSkillDraftCard(block: SkillDraft) {
  return <DozoSkillDraftCard key={`skill-${block.skillId}`} block={block} />;
}

/**
 * The messages drawn as a card of Dozo's own instead of upstream's: a handoff in a one-to-one chat,
 * and a card with several questions or one that takes several options. Undefined for any other.
 */
export function dozoMessageCard({
  message,
  groupId,
  canAnswer,
  onAnswer,
  ...marker
}: {
  message: MobileMessage;
  groupId?: string;
  canAnswer: boolean;
  onAnswer: (message: MobileMessage, answer: string) => Promise<void>;
} & Pick<ComponentProps<typeof DozoHandoffMarker>, "bots" | "onOpenBot" | "actionProps">) {
  const handoff = message.blocks.find((block) => block.kind === "handoff");
  if (handoff && !groupId)
    return <DozoHandoffMarker {...marker} handoff={handoff} botId={message.botId} />;
  const ask = message.blocks.find((block) => block.kind === "ask" && block.actions?.length);
  if (ask?.kind !== "ask" || !dozoIsQuestionsCard(ask)) return undefined;
  return (
    <DozoAskQuestions
      block={ask}
      canAnswer={canAnswer}
      onAnswer={(answer) => onAnswer(message, answer)}
    />
  );
}

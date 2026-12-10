import { ALLOW_ANY_SITE_ANSWER } from "@rakazo/contracts";
import { isApprovalAskBlock } from "@rakazo/core";
import { Check } from "lucide-react";
import { DozoApprovalSeal } from "../lib/dozo-lazy-surfaces";
import type { AskBlock } from "./messages/AskCard";

/**
 * The answers that allow what the card asked: once, always (for this site or every site), for this
 * run (dozo-screen-run.ts) and in this chat (dozo-chat-allow.ts).
 */
const ALLOWING = new Set(["allow", "always", ALLOW_ANY_SITE_ANSWER, "allow_run", "allow_chat"]);

/**
 * Whether an answered card leaves the approval seal: an approval or an instruction change that
 * was allowed, and has not expired. A refusal, a question and an expired card never do.
 */
export function dozoSealsAnswer(block: AskBlock, answer: string | undefined): boolean {
  if (!answer || block.expired || !ALLOWING.has(answer)) return false;
  return isApprovalAskBlock(block) || Boolean(block.instructionUpdate);
}

/**
 * The mark beside an answered card's words, in place of upstream's tick (an anchored rule in
 * AskCard.tsx): the red seal where the answer allowed something, the tick otherwise. `fresh` says
 * the person has just answered in this card, so the seal is pressed now.
 */
export function DozoAnsweredMark({
  block,
  answer,
  fresh,
}: {
  block: AskBlock;
  answer: string | undefined;
  fresh: boolean;
}) {
  return dozoSealsAnswer(block, answer) ? (
    <DozoApprovalSeal stamp={fresh} />
  ) : (
    <Check aria-hidden className="size-4" />
  );
}

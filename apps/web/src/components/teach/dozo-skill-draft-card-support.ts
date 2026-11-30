// What the draft card keeps apart from its markup: the block it shows, what it sends, its fields.
import type { DozoTeachValue, DozoTeachValueDecision, SkillPlaybook } from "@rakazo/contracts";
import type { TeachValueChoice } from "./dozo-teach-value-row";
import { defaultValueName } from "./dozo-teach-value-row";

export type SkillDraftBlock = {
  kind: "skill_draft";
  skillId: string;
  name: string;
  goal: string;
  playbook: SkillPlaybook;
  status: "draft" | "saved";
};

export type Choice = TeachValueChoice;

/** What a draft is saved or tested with: its fields, a decision for each typed value, the
 * clicked pictures the teacher took away, and the labels they kept. */
export type Sent = {
  fields: string;
  name: string;
  playbook: SkillPlaybook;
  decisions: Record<string, DozoTeachValueDecision>;
  removedTargets: string[];
  labels: Record<string, string>;
};

/** What a step may quote of a label: one line, no input braces or quotes, 60 characters. */
export const LABEL_MAX = 60;
export const plainLabel = (text: string) => text.replace(/[{}"\p{Cc}]/gu, "").slice(0, LABEL_MAX);

export function fieldsOf(block: SkillDraftBlock): string {
  return JSON.stringify({ name: block.name, playbook: block.playbook });
}

export function savedSnapshot(block: SkillDraftBlock): string | null {
  return block.status === "saved" ? fieldsOf(block) : null;
}

/**
 * Every value is an input by default, hidden when it was typed as protected input: nothing typed
 * is kept in the skill unless the teacher picks Fixed, since a password typed into an unprotected
 * field cannot be told apart.
 */
export function defaultChoice(value: DozoTeachValue): Choice {
  const name = value.suggestion?.name || defaultValueName(value.placeholder);
  return { action: value.secret ? "hidden" : "variable", name };
}

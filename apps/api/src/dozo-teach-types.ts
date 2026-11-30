import type { DozoTeachValueDecision, SkillPlaybook } from "@rakazo/contracts";
import type { createTaughtSkillsService } from "./dozo-taught-skills.js";
import type { TeachClickLabeller } from "./dozo-teach-labels.js";
import type { TeachValueSuggester } from "./dozo-teach-suggest.js";

// The shapes the teach review procedures share.

export type TaughtSkills = Pick<
  ReturnType<typeof createTaughtSkillsService>,
  "updateDraft" | "save" | "testRun" | "decideSavedValues" | "recordKeys"
>;

export type DozoTeachInput = {
  skillId: string;
  name?: string;
  playbook: SkillPlaybook;
  decisions: Record<string, DozoTeachValueDecision>;
  removedTargets?: string[];
  /** The labels the teacher saw and kept, by click id. */
  labels?: Record<string, string>;
};

/** What the teach routes need from the server that the router's own dependencies do not carry. */
export interface DozoTeachWiring {
  /** Absent when the server has no model runtime to ask; the review then has no suggestions. */
  suggest?: TeachValueSuggester;
  /** Absent likewise; the clicks' steps then say only their window. */
  label?: TeachClickLabeller;
}

export type Skill = {
  id: string;
  userId: string;
  botId: string;
  name: string;
  goal: string;
  status: string;
  playbook: unknown;
  recording: unknown;
};

// What a taught skill's save checks and keeps of its recording: the readable shape, the labels, the clicks.
import { parseRecording } from "@rakazo/adapters";
import type { DozoTeachValueDecision, SkillPlaybook } from "@rakazo/contracts";
import { TeachRecordingSchema } from "@rakazo/contracts";
import type { TeachClickTarget, TeachRecordingEvent } from "@rakazo/core";
import { ClientError, clicksBeforeSecrets } from "@rakazo/core";
import { JsonColumnMismatchError, readJsonColumn, storedTeachTargets } from "@rakazo/db";

/** A save or test of a skill whose stored recording is not in its shape. */
export const TEACH_RECORDING_UNREADABLE = "teach_recording_unreadable";

/**
 * A skill's recording, checked against its schema before anything walks its events: one in
 * another shape is a refusal the person can act on (teach the skill again), not a server error.
 */
export function teachRecordingOf(skill: { id: string; recording: unknown }) {
  const row = { table: "taught_skills", column: "recording", id: skill.id };
  try {
    // Checked item by item; the parse below keeps what the schema would strip (`typed`).
    readJsonColumn(TeachRecordingSchema, skill.recording, row, "reject");
  } catch (error) {
    if (!(error instanceof JsonColumnMismatchError)) throw error;
    throw new ClientError(
      "CONFLICT",
      "This skill's recording cannot be read. Teach it again.",
      TEACH_RECORDING_UNREADABLE,
    );
  }
  return parseRecording(skill.recording);
}

/** A decision about a saved skill's values made on steps that changed since they were read. */
export const SKILL_CHANGED = "skill_changed";

/** A save or test that decides about values of a skill no longer a draft. */
export const SKILL_NOT_DRAFT = "skill_not_draft";

/** The draft as the card sends it, and the teacher's decision for each value typed. */
export type TeachSaveEdit = {
  playbook: SkillPlaybook;
  decisions: Record<string, DozoTeachValueDecision>;
  /** Ids of the clicks whose picture the teacher removed: their steps keep the coordinate. */
  removedTargets?: string[];
  /** What each kept click hit, by click id, as the teacher saw and kept it. */
  labels?: Record<string, string>;
};

/**
 * Refuses labels for a click with no picture kept for the teacher (removed, never taken, or
 * values gone): a label is only ever the teacher's edit of what the model said about a picture
 * they saw. Their text the contract already holds to plain, short, one-line text.
 */
export function checkTeachLabels(
  labels: Record<string, string> | undefined,
  images: ReadonlyArray<{ eventIndex: number }>,
) {
  const pictured = new Set(images.map((image) => teachTargetId(image.eventIndex)));
  if (Object.keys(labels ?? {}).some((id) => !pictured.has(id))) {
    throw new ClientError("BAD_REQUEST", "A label is for a picture that is no longer kept");
  }
}

/** A recorded click's id: the index of its event in the drafted recording. */
export const teachTargetId = (eventIndex: number) => String(eventIndex);

/**
 * The clicks whose step may say what they hit: not removed by the teacher, and not followed by
 * a hidden value (protected input, or one the teacher chose Hidden for), whose picture, label
 * and window are never kept. Each with its window and, when given, its label.
 */
export function keptTeachClicks(
  skillId: string,
  recording: unknown,
  events: TeachRecordingEvent[],
  edit: Pick<TeachSaveEdit, "decisions" | "removedTargets" | "labels">,
): TeachClickTarget[] {
  const hidden = Object.entries(edit.decisions).flatMap(([placeholder, decision]) =>
    decision.action === "hidden" ? [placeholder] : [],
  );
  const secret = clicksBeforeSecrets(events, hidden);
  const removed = new Set(edit.removedTargets ?? []);
  return storedTeachTargets(skillId, recording).flatMap((target) => {
    const id = teachTargetId(target.eventIndex);
    if (removed.has(id) || secret.has(target.eventIndex)) return [];
    const label = edit.labels?.[id];
    return [
      {
        eventIndex: target.eventIndex,
        ...(target.window ? { window: target.window } : {}),
        ...(label ? { label } : {}),
      },
    ];
  });
}

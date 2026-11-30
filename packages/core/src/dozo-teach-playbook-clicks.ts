/** Saying in a skill's steps what each recorded click hit. */

import type { TeachClick } from "./dozo-teach-playbook-walk.js";
import { walkRecording } from "./dozo-teach-playbook-walk.js";
import type { SkillPlaybook, TeachRecordingEvent } from "./skills/teach-playbook.js";

/** What a recorded click hit, as the save writes it into its step. */
export type TeachClickTarget = { eventIndex: number; window?: string; label?: string };

/**
 * Where each click's step is in `steps`, by event: matched in order by the words the builder
 * wrote, so a step the teacher rewrote or removed has none.
 */
export function clickStepIndexes(
  steps: string[],
  events: TeachRecordingEvent[],
): Map<number, number> {
  const indexes = new Map<number, number>();
  let from = 0;
  for (const click of walkRecording(events).clicks) {
    const at = steps.indexOf(click.step, from);
    if (at < 0) continue;
    indexes.set(click.eventIndex, at);
    from = at + 1;
  }
  return indexes;
}

const LABEL_MAX = 60;
const WINDOW_MAX = 80;
/** A click step that quotes what it hit, as `describeClick` writes it. */
export const QUOTED_CLICK = /" \(near -?\d+, -?\d+\)\.$/;

/** Model or window text made safe to quote in a step: one line, no input braces or quotes. */
function quoted(text: string | undefined, max: number): string | undefined {
  const clean = text
    ?.replace(/[\p{Cc}{}"]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
  return clean ? `"${clean}"` : undefined;
}

function describeClick(click: TeachClick, target: TeachClickTarget): string {
  const label = quoted(target.label, LABEL_MAX);
  const window = quoted(target.window, WINDOW_MAX);
  if (!label && !window) return click.step;
  const verb =
    click.button === "left"
      ? "Click"
      : `${click.button.charAt(0).toUpperCase()}${click.button.slice(1)}-click`;
  return [verb, label, window && `in ${window}`, `(near ${click.x}, ${click.y}).`]
    .filter(Boolean)
    .join(" ");
}

/**
 * Says in each click's step what it hit, as `Click "Submit button" in "Form" (near 208, 206).`:
 * the thing clicked is what to look for, the coordinate only a hint. A step the teacher rewrote
 * stays as written.
 */
export function withClickTargets(
  playbook: SkillPlaybook,
  events: TeachRecordingEvent[],
  targets: TeachClickTarget[],
): SkillPlaybook {
  const clicks = new Map(walkRecording(events).clicks.map((click) => [click.eventIndex, click]));
  const indexes = clickStepIndexes(playbook.steps, events);
  const steps = [...playbook.steps];
  for (const target of targets) {
    const click = clicks.get(target.eventIndex);
    const at = indexes.get(target.eventIndex);
    if (click && at !== undefined) steps[at] = describeClick(click, target);
  }
  return { ...playbook, steps };
}

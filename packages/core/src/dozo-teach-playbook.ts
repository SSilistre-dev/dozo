import { inputLabel } from "./dozo-teach-playbook-values.js";
import type { RecordedEvent, TeachTypedValue } from "./dozo-teach-playbook-walk.js";
import { walkRecording } from "./dozo-teach-playbook-walk.js";
import type { SkillPlaybook, TeachRecordingEvent, TeachSnapshot } from "./skills/teach-playbook.js";
import {
  DEFAULT_APPROVAL,
  DEFAULT_FAILURE,
  DEFAULT_STEP,
  DEFAULT_WHAT_TO_RETURN,
  DEFAULT_WHEN_TO_USE,
  playbookHowToCheck,
} from "./skills/teach-playbook.prompt.js";

// Upstream's module, with the two names below replaced: local exports win over a star re-export.
export * from "./skills/teach-playbook.js";

export type { TeachClickTarget } from "./dozo-teach-playbook-clicks.js";
export { clickStepIndexes, withClickTargets } from "./dozo-teach-playbook-clicks.js";
export type { TeachValueDecision } from "./dozo-teach-playbook-values.js";
export {
  applyValueDecisions,
  formatSkillRunPrompt,
  savedSkillLiterals,
  TEACH_NAME_TAKEN,
  TEACH_SKILL_GONE,
  teachInputName,
} from "./dozo-teach-playbook-values.js";
export type { TeachTypedValue } from "./dozo-teach-playbook-walk.js";

/** Where a window title names its application: after the last of these. */
const TITLE_SEPARATORS = [" - ", " \u2013 ", " \u2014 "];
/** Longer than this, the last part of a title is a document or a page, not an application. */
const APP_NAME_MAX = 40;
const APP_NAME_WORDS_MAX = 4;
/** A typed value shorter than this, normalised, is too common to tell apart from a name. */
const TYPED_MATCH_MIN = 3;

/** Case, accents, spacing, separators and punctuation removed, so a reworded copy still matches. */
function comparable(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ı/g, "i")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

/** Whether a title part may be something typed or opened rather than an application's name. */
function unsureAppName(part: string): boolean {
  const words = part.split(/\s+/);
  return (
    part.length > APP_NAME_MAX ||
    words.length > APP_NAME_WORDS_MAX ||
    /[@/\\]/.test(part) ||
    // A word of letters and digits together reads as an id, a code or a password.
    words.some((word) => /\p{L}/u.test(word) && /\p{N}/u.test(word))
  );
}

/**
 * The application a window title names (its trailing " - App" or " — App" segment), or null when
 * it names none. The rest of a title can show what the person typed or opened (a search term, a
 * document, an address), so only this part is ever kept, and not even that when it looks like
 * anything but a name or matches, either way round, a value typed in the recording (`typed`: the
 * texts known; protected input has none to compare).
 */
export function teachAppName(title: string, typed: readonly string[]): string | null {
  const at = Math.max(...TITLE_SEPARATORS.map((separator) => title.lastIndexOf(separator)));
  if (at < 0) return null;
  const separator = TITLE_SEPARATORS.find((candidate) => title.startsWith(candidate, at))!;
  const part = title.slice(at + separator.length).trim();
  if (!part || unsureAppName(part)) return null;
  const name = comparable(part);
  const matches = typed.some((text) => {
    const value = comparable(text);
    return value.length >= TYPED_MATCH_MIN && (name.includes(value) || value.includes(name));
  });
  return matches ? null : part;
}

/** The texts typed in a recording that are known, for `teachAppName`. */
function typedTexts(values: TeachTypedValue[]): string[] {
  return values.flatMap((value) => (value.text === null ? [] : [value.text]));
}

/**
 * Upstream's playbook, except that no typed or pasted text enters it: each value is a
 * `{{value N}}` placeholder, listed after the goal in `inputs` (marked when protected).
 */
export function buildPlaybookFromRecording(
  goal: string,
  events: TeachRecordingEvent[],
  snapshots: TeachSnapshot[] = [],
): SkillPlaybook {
  const { steps, values } = walkRecording(events);
  const trimmed = goal.trim();
  const title = snapshots.at(-1)?.summary;
  return {
    whenToUse: trimmed || DEFAULT_WHEN_TO_USE,
    inputs: [
      ...(trimmed ? [trimmed] : []),
      ...values.map((value) => inputLabel(value.placeholder.slice(2, -2), value.secret)),
    ],
    steps: steps.length ? steps : [DEFAULT_STEP],
    // The last window's application, never the rest of its title.
    howToCheck: playbookHowToCheck((title && teachAppName(title, typedTexts(values))) || undefined),
    whatToReturn: DEFAULT_WHAT_TO_RETURN,
    approvalBoundaries: DEFAULT_APPROVAL,
    failureHandling: DEFAULT_FAILURE,
  };
}

/** The values typed while teaching, numbered as the playbook's placeholders are. */
export function typedValuesFromRecording(events: TeachRecordingEvent[]): TeachTypedValue[] {
  return walkRecording(events).values;
}

/**
 * The events with what was typed forgotten: each typed run becomes one `{ at, kind: "key", typed:
 * true }` event at its first event's time (marked `sensitive` when protected), so neither its
 * text, its length nor its timing is left; a run that left no value is dropped. The steps and
 * their numbering built from the result are the same as from the original.
 */
export function scrubTeachEvents(events: TeachRecordingEvent[]): TeachRecordingEvent[] {
  return scrubTeachRecordingEvents(events).events;
}

/**
 * `scrubTeachEvents`, and where each event that is kept as it was (a click, a key step) is in
 * the result, by its index before: the clicks' targets move with them.
 */
export function scrubTeachRecordingEvents(events: TeachRecordingEvent[]): {
  events: TeachRecordingEvent[];
  indexOf: Map<number, number>;
} {
  const { runs } = walkRecording(events);
  const scrubbed: TeachRecordingEvent[] = [];
  const indexOf = new Map<number, number>();
  const keep = (from: number, to: number) => {
    for (let index = from; index < to; index += 1) {
      indexOf.set(index, scrubbed.length);
      scrubbed.push(events[index]!);
    }
  };
  let next = 0;
  for (const run of runs) {
    keep(next, run.first);
    if (run.value) {
      const marker: RecordedEvent = {
        at: events[run.first]!.at,
        kind: "key",
        typed: true,
        ...(run.value.secret ? { sensitive: true } : {}),
      };
      scrubbed.push(marker);
    }
    next = run.last + 1;
  }
  keep(next, events.length);
  return { events: scrubbed, indexOf };
}

/**
 * The events of the clicks whose next typed value is secret: protected input, or one of
 * `alsoSecret` (placeholders the teacher chose Hidden for). Every click since the value before it
 * counts, not only the last: the field may have been clicked twice, or something else clicked in
 * between. What such a click hit is never kept: no picture, no label, no window.
 */
export function clicksBeforeSecrets(
  events: TeachRecordingEvent[],
  alsoSecret: Iterable<string> = [],
): Set<number> {
  const { values, clicks } = walkRecording(events);
  const secret = new Set(alsoSecret);
  for (const value of values) if (value.secret) secret.add(value.placeholder);
  return new Set(
    clicks.flatMap((click) =>
      click.value !== undefined && secret.has(click.value) ? [click.eventIndex] : [],
    ),
  );
}

/** Set on a recording once what was typed in it is forgotten, so it is never done twice. */
const FORGOTTEN = "dozoScrubbed";

/** Whether a stored recording already had what was typed in it forgotten. */
export function teachTypingForgotten(recording: unknown): boolean {
  return (
    typeof recording === "object" &&
    recording !== null &&
    "dozoScrubbed" in recording &&
    recording.dozoScrubbed === true
  );
}

/**
 * A recording with what was typed and opened in it forgotten: each typed run is one event (as
 * `scrubTeachEvents`), every window title keeps only its application's name (a snapshot whose
 * title names none is dropped, its event kept without a title so the steps stay the same), and
 * cached value suggestions and the key batches' order go. Marked, so a recording already forgotten is left as it is: its
 * titles are already application names, which would not survive a second pass.
 */
export function forgetTeachTyping<
  R extends { events: TeachRecordingEvent[]; snapshots: TeachSnapshot[] },
>(recording: R, forgotten = teachTypingForgotten(recording)) {
  // The suggestions cached by older drafts, and where the key batches stood while recording.
  const {
    dozoSuggestions: _cached,
    dozoKeyOrder: _order,
    ...kept
  } = recording as R & { dozoSuggestions?: unknown; dozoKeyOrder?: unknown };
  if (forgotten) return { ...kept, [FORGOTTEN]: true as const };
  const typed = typedTexts(typedValuesFromRecording(recording.events));
  const events = scrubTeachEvents(recording.events).map((event) => {
    if (event.kind !== "snapshot" || event.summary === undefined) return event;
    const { summary, ...rest } = event;
    const app = teachAppName(summary, typed);
    return app ? { ...rest, summary: app } : rest;
  });
  const snapshots = recording.snapshots.flatMap((snapshot) => {
    const app = teachAppName(snapshot.summary, typed);
    return app ? [{ ...snapshot, summary: app }] : [];
  });
  return { ...kept, events, snapshots, [FORGOTTEN]: true as const };
}

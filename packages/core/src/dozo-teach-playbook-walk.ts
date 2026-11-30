/**
 * The one walk over a recording: where typed runs, clicks and drags are told apart, and the types
 * it hands to the rest of the playbook.
 */

import type { TeachRecordingEvent } from "./skills/teach-playbook.js";
import { scrollDirection } from "./skills/teach-playbook.js";

/**
 * A value typed or pasted while teaching. Its text never enters the playbook: the steps hold
 * `placeholder` (`{{value N}}`, numbered in the order typed) until the teacher decides what it is.
 * `secret` is the protected-input mark, the only thing besides the teacher's own choice that makes
 * a value secret. `text` is null for protected input (never stored) and for typing that cannot be
 * rebuilt safely (an edit outside what was typed, a protected paste in the middle).
 */
export type TeachTypedValue = {
  placeholder: string;
  text: string | null;
  secret: boolean;
};

/**
 * A click step of the recording: the event it came from (a plain click, or a press and release
 * in place), the step as first written, and the placeholder of the value typed next, if any: the
 * same for every click since the value before, so a second click on a field (or anywhere) before
 * typing counts as much as the last one.
 */
export type TeachClick = {
  eventIndex: number;
  step: string;
  button: string;
  x: number;
  y: number;
  value?: string;
};

/**
 * A recorded event, plus the one shape the fork stores in place of a typed run once its text is
 * forgotten: `{ at, kind: "key", typed: true }` (and `sensitive` when it was protected).
 */
export type RecordedEvent = TeachRecordingEvent & { typed?: boolean };

/** Keys that edit the text being typed; outside a value they are steps of their own. */
const EDIT_KEYS = /* @__PURE__ */ new Set([
  "Backspace",
  "Delete",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
]);
/** Keys that move to another line or entry: inside a value its text can no longer be known. */
const BLIND_KEYS = /* @__PURE__ */ new Set(["ArrowUp", "ArrowDown"]);

export function placeholderOf(index: number): string {
  return `{{value ${index}}}`;
}

/** A click step as the builder writes it, before anything says what was clicked. */
function clickStep(button: string, x: number, y: number): string {
  return `Click ${button} button at (${x}, ${y}).`;
}

function describePointer(event: TeachRecordingEvent): string {
  const action = event.type ?? "click";
  const button = event.button ?? "left";
  const at = `(${event.x ?? 0}, ${event.y ?? 0})`;
  if (action === "move") return `Move pointer to ${at}.`;
  if (action === "down") return `Press ${button} button at ${at}.`;
  if (action === "up") return `Release ${button} button at ${at}.`;
  if (action === "click") return clickStep(button, event.x ?? 0, event.y ?? 0);
  return `${action} ${button} button at ${at}.`;
}

function describeScroll(event: TeachRecordingEvent): string {
  const direction = scrollDirection(event.type);
  const amount = Number(event.text ?? 3);
  const at = event.x !== undefined && event.y !== undefined ? ` at (${event.x}, ${event.y})` : "";
  return Number.isFinite(amount) && amount > 1
    ? `Scroll ${direction} ${amount} times${at}.`
    : `Scroll ${direction}${at}.`;
}

/** One stretch of typing: the text rebuilt with its cursor, and the events it spans. */
type TypedRun = {
  chars: string[];
  cursor: number;
  protected: boolean;
  unknown: boolean;
  first: number;
  last: number;
};

/** The events of one typed run, and whether it left a value (an emptied field leaves none). */
type RunSpan = { first: number; last: number; value: TeachTypedValue | null };

/** Applies an editing key to the run; one reaching past what was typed makes its text unknown. */
function editRun(run: TypedRun, key: string) {
  const { chars, cursor } = run;
  if (key === "Home") run.cursor = 0;
  else if (key === "End") run.cursor = chars.length;
  else if (key === "Backspace" && cursor > 0) {
    chars.splice(cursor - 1, 1);
    run.cursor -= 1;
  } else if (key === "Delete" && cursor < chars.length) chars.splice(cursor, 1);
  else if (key === "ArrowLeft" && cursor > 0) run.cursor -= 1;
  else if (key === "ArrowRight" && cursor < chars.length) run.cursor += 1;
  else run.unknown = true;
}

/**
 * The one walk over a recording: upstream's steps, with every typed run (keys, pastes and
 * protected input in a row, with the edits made to them) replaced by its placeholder. Tab, Enter
 * and every other key end a run and stay steps. The playbook, the value list and the scrub all
 * come from here, so their numbering cannot drift apart.
 */
export function walkRecording(events: RecordedEvent[]): {
  steps: string[];
  values: TeachTypedValue[];
  runs: RunSpan[];
  clicks: TeachClick[];
} {
  const steps: string[] = [];
  const values: TeachTypedValue[] = [];
  const runs: RunSpan[] = [];
  const clicks: TeachClick[] = [];
  let run: TypedRun | null = null;
  let drag: {
    eventIndex: number;
    button: string;
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
  } | null = null;
  // The click steps since the last value, until a value is typed after them.
  let pending: TeachClick[] = [];

  function addClick(eventIndex: number, button: string, x: number, y: number) {
    const step = clickStep(button, x, y);
    const click = { eventIndex, step, button, x, y };
    pending.push(click);
    clicks.push(click);
    steps.push(step);
  }

  function endRun() {
    if (!run) return;
    const blind = run.protected || run.unknown;
    let value: TeachTypedValue | null = null;
    if (blind || run.chars.length) {
      value = {
        placeholder: placeholderOf(values.length + 1),
        text: blind ? null : run.chars.join(""),
        secret: run.protected,
      };
      values.push(value);
      steps.push(`Type ${value.placeholder}.`);
      for (const click of pending) click.value = value.placeholder;
      pending = [];
    }
    runs.push({ first: run.first, last: run.last, value });
    run = null;
  }

  /**
   * Adds the event at `index` to the current run, starting one if needed. Protected input
   * (`protectedInput` true) and plain typing (false) never share a run: where one starts or ends
   * is a value boundary, so text typed right before a protected paste stays its own value. An
   * editing key (null) belongs to whichever run it edits.
   */
  function joinRun(index: number, protectedInput: boolean | null): TypedRun {
    flushDrag();
    if (run && protectedInput !== null && run.protected !== protectedInput) endRun();
    run ??= {
      chars: [],
      cursor: 0,
      protected: protectedInput === true,
      unknown: false,
      first: index,
      last: index,
    };
    run.last = index;
    return run;
  }

  function insert(index: number, text: string) {
    const current = joinRun(index, false);
    // Counted in code points: an emoji is two UTF-16 units but one character typed.
    const chars = [...text];
    current.chars.splice(current.cursor, 0, ...chars);
    current.cursor += chars.length;
  }

  function flushDrag() {
    if (!drag) return;
    const moved = Math.hypot(drag.toX - drag.fromX, drag.toY - drag.fromY) >= 8;
    if (moved) {
      steps.push(
        `Drag ${drag.button} button from (${drag.fromX}, ${drag.fromY}) to (${drag.toX}, ${drag.toY}).`,
      );
    } else {
      addClick(drag.eventIndex, drag.button, drag.fromX, drag.fromY);
    }
    drag = null;
  }

  function pointer(event: TeachRecordingEvent, eventIndex: number) {
    const action = event.type ?? "click";
    const x = event.x ?? 0;
    const y = event.y ?? 0;
    if (action === "down") {
      flushDrag();
      drag = { eventIndex, button: event.button ?? "left", fromX: x, fromY: y, toX: x, toY: y };
      return;
    }
    if (action === "move" && drag) {
      drag.toX = x;
      drag.toY = y;
      return;
    }
    if (action === "up" && drag) {
      drag.toX = x;
      drag.toY = y;
      flushDrag();
      return;
    }
    flushDrag();
    if (action === "click") addClick(eventIndex, event.button ?? "left", x, y);
    else steps.push(describePointer(event));
  }

  function key(event: RecordedEvent, index: number) {
    if (event.typed || event.sensitive) {
      // A run whose text is already forgotten, or protected input: no text to rebuild.
      const current = joinRun(index, event.sensitive === true);
      if (!event.sensitive) current.unknown = true;
      return;
    }
    const name = event.key;
    if (!name) return;
    if ([...name].length === 1) {
      insert(index, name);
      return;
    }
    if (run && (EDIT_KEYS.has(name) || BLIND_KEYS.has(name))) {
      const current = joinRun(index, null);
      if (BLIND_KEYS.has(name)) current.unknown = true;
      else editRun(current, name);
      return;
    }
    endRun();
    flushDrag();
    steps.push(`Press key: ${name}.`);
  }

  events.forEach((event, index) => {
    if (event.kind === "key") {
      key(event, index);
      return;
    }
    if (event.kind === "clipboard") {
      if (event.sensitive) joinRun(index, true);
      else if (event.text) insert(index, event.text);
      return;
    }
    endRun();
    if (event.kind === "pointer") {
      pointer(event, index);
      return;
    }
    flushDrag();
    if (event.kind === "scroll") steps.push(describeScroll(event));
  });
  endRun();
  flushDrag();
  return { steps, values, runs, clicks };
}

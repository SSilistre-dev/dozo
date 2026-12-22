// What a review's answer may change in the bot's notes, as pure functions on the notes' lines.
import type { DozoLearningChange } from "@rakazo/contracts";
import { DozoLearningNoteKind, DozoLearningNoteText, dozoLearningLine } from "@rakazo/contracts";
import { botMemoryBudget } from "@rakazo/core/node/bot-memory-limit";
import * as z from "zod";
import {
  LEARNING_MAX_CHANGES,
  LEARNING_SKILL_LINE_MAX_CHARS,
  LEARNING_SKILL_MAX_INPUTS,
  LEARNING_SKILL_MAX_STEPS,
  LEARNING_SKILL_MIN_STEPS,
  LEARNING_SKILL_NAME_MAX_CHARS,
} from "./dozo-learning-review.prompt.js";
import type { LearningChangeInput } from "./dozo-learning-store.js";
import { editMemory } from "./memory/memory-tools.js";

const skillLine = dozoLearningLine(LEARNING_SKILL_LINE_MAX_CHARS);

/** A suggested skill as the answer gives it: one line per field, a bounded list of steps. */
const SkillSuggestion = z
  .object({
    name: dozoLearningLine(LEARNING_SKILL_NAME_MAX_CHARS),
    whenToUse: skillLine,
    inputs: z.array(dozoLearningLine(LEARNING_SKILL_NAME_MAX_CHARS)).max(LEARNING_SKILL_MAX_INPUTS),
    steps: z.array(skillLine).min(LEARNING_SKILL_MIN_STEPS).max(LEARNING_SKILL_MAX_STEPS),
    whatToReturn: skillLine,
  })
  .strict();
export type LearningSkillSuggestion = z.infer<typeof SkillSuggestion>;

/** The answer's contract; anything else applies nothing. */
const Answer = z
  .object({
    changes: z
      .array(
        z.discriminatedUnion("op", [
          z
            .object({
              op: z.literal("add"),
              kind: DozoLearningNoteKind,
              text: DozoLearningNoteText,
            })
            .strict(),
          z
            .object({
              op: z.literal("update"),
              id: z.string(),
              kind: DozoLearningNoteKind,
              text: DozoLearningNoteText,
            })
            .strict(),
          z.object({ op: z.literal("remove"), id: z.string() }).strict(),
        ]),
      )
      .max(LEARNING_MAX_CHANGES),
    // An answer of the first step has none.
    skill: SkillSuggestion.nullable().optional(),
  })
  .strict();
export type LearningOp = z.infer<typeof Answer>["changes"][number];

/** The JSON object in a reply, also when the model wrapped it in a code fence. */
function jsonObjectIn(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/**
 * The changes and the skill a reply asks for, or null when it breaks the contract or names an
 * unknown id: then nothing of it is used, the skill neither.
 */
export function parseLearningReply(
  text: string,
  ids: ReadonlySet<string>,
): { ops: LearningOp[]; skill: LearningSkillSuggestion | null } | null {
  const parsed = Answer.safeParse(jsonObjectIn(text));
  if (!parsed.success) return null;
  const { changes, skill } = parsed.data;
  if (!changes.every((change) => change.op === "add" || ids.has(change.id))) return null;
  return { ops: changes, skill: skill ?? null };
}

/** The changes a reply asks for, or null when it breaks the contract or names an unknown id. */
export function parseLearningAnswer(text: string, ids: ReadonlySet<string>): LearningOp[] | null {
  return parseLearningReply(text, ids)?.ops ?? null;
}

/**
 * The one key a note is compared by against the lines the owner turned down: every run of
 * whitespace (what `\s` matches, no-break spaces included) is one space, the ends trimmed, and
 * case ignored, so a line written again with other spacing or case is the same line.
 */
export function learningNoteKey(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

export const linesOf = (content: string) => content.replace(/\r\n/g, "\n").split("\n");

/** How many lines read exactly `line`: a change reaches a line only when it is the one. */
export const countOf = (lines: readonly string[], line: string) =>
  lines.reduce((count, value) => count + (value === line ? 1 : 0), 0);

/** The lines with the trailing empty ones dropped, so one more goes at the end. */
const withoutTrailingBlank = (lines: string[]) => linesOf(joinLines(lines)).slice(0, -1);

function joinLines(lines: string[]): string {
  const kept = [...lines];
  while (kept.length && kept.at(-1) === "") kept.pop();
  return kept.length ? `${kept.join("\n")}\n` : "";
}

/**
 * The notes with a review's changes applied, and what was applied. An update or a remove reaches
 * only the review's own line (`own`: id to line), and only while exactly one line reads as it
 * wrote it; an add is appended. A line the owner turned down (`rejected`) is never written again,
 * in any spacing or case (learningNoteKey).
 * Edits to own lines come first, so they can make room: a change that would grow the notes past
 * the remember tool's limit (or `maxBytes`) is dropped. The owner's lines are never touched.
 */
export function applyLearningOps(
  content: string,
  ops: LearningOp[],
  own: ReadonlyMap<string, string>,
  rejected: ReadonlySet<string> = new Set(),
  maxBytes?: number,
): { content: string; applied: LearningChangeInput[] } {
  let lines = linesOf(content);
  const applied: LearningChangeInput[] = [];
  const { limit, measure } = botMemoryBudget(maxBytes);
  const fits = (next: string[]) => {
    const size = measure(joinLines(next));
    return size <= limit || size <= measure(joinLines(lines));
  };
  const present = (text: string) => lines.some((line) => line.trim() === text);
  const refused = new Set([...rejected].map(learningNoteKey));
  const turnedDown = (text: string) => refused.has(learningNoteKey(text));
  const edits = ops.filter((op) => op.op !== "add");
  const adds = ops.filter((op) => op.op === "add");
  for (const op of edits) {
    const line = own.get(op.id);
    if (line === undefined || countOf(lines, line) !== 1) continue;
    const at = lines.indexOf(line);
    if (op.op === "remove") {
      lines = lines.filter((_, index) => index !== at);
      applied.push({ kind: "remove", before: line, after: null });
      continue;
    }
    if (op.text === line || present(op.text) || turnedDown(op.text)) continue;
    const next = lines.map((value, index) => (index === at ? op.text : value));
    if (!fits(next)) continue;
    lines = next;
    applied.push({ kind: "update", before: line, after: op.text });
  }
  // An add is the remember tool's: appended once, refused past the cap.
  for (const op of adds) {
    if (turnedDown(op.text)) continue;
    const current = joinLines(lines);
    const edit = editMemory(current, [{ action: "add", content: op.text }], maxBytes);
    if ("error" in edit || edit.content === current) continue;
    lines = linesOf(edit.content);
    applied.push({ kind: "add", before: null, after: op.text });
  }
  return { content: applied.length ? joinLines(lines) : content, applied };
}

/**
 * The notes with one change undone, or null when its line is no longer exactly once as the
 * review left it.
 */
export function undoLearningEdit(
  content: string,
  change: Pick<DozoLearningChange, "kind" | "before" | "after">,
): string | null {
  const lines = linesOf(content);
  if (change.kind === "remove") {
    const before = change.before ?? "";
    return lines.includes(before) ? content : joinLines([...withoutTrailingBlank(lines), before]);
  }
  const after = change.after ?? "";
  if (countOf(lines, after) !== 1) return null;
  const at = lines.indexOf(after);
  if (change.kind === "add") return joinLines(lines.filter((_, index) => index !== at));
  return joinLines(lines.map((line, index) => (index === at ? (change.before ?? "") : line)));
}

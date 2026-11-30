/** What the teacher decides about typed values, and how a skill's inputs reach its run prompt. */

import {
  SKILL_CLICK_TARGETS_NOTE,
  skillGivenInputs,
  skillInputsInstruction,
} from "./dozo-teach-playbook.prompt.js";
import { QUOTED_CLICK } from "./dozo-teach-playbook-clicks.js";
import type { TeachTypedValue } from "./dozo-teach-playbook-walk.js";
import { placeholderOf } from "./dozo-teach-playbook-walk.js";
import { ClientError } from "./primitives/client-error.js";
import type { SkillPlaybook } from "./skills/teach-playbook.js";
import { formatSkillRunPrompt as upstreamFormatSkillRunPrompt } from "./skills/teach-playbook.js";
import { DEFAULT_STEP } from "./skills/teach-playbook.prompt.js";

/** What the teacher decided for one typed value; `hidden` is an input typed from a saved login. */
export type TeachValueDecision =
  | { action: "variable"; name: string }
  | { action: "hidden"; name: string }
  | { action: "fixed" }
  | { action: "remove" };

/** How a secret input is listed in `inputs`, so the run prompt can tell it apart. */
const SECRET_MARK = " (secret)";
const PLACEHOLDER_LABEL = /^value \d+(?: \(secret\))?$/;
const INPUT_IN_STEP = /\{\{([^{}]+)\}\}/g;
const NAME_MAX = 40;

export function inputLabel(name: string, secret: boolean): string {
  return secret ? `${name}${SECRET_MARK}` : name;
}

/** Lowercase letters, digits and underscores, at most 40; accents are dropped, not the letter. */
export function teachInputName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ı/g, "i")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, NAME_MAX)
    .replace(/_+$/, "");
}

/** The name an input is listed under, without the secret mark. */
function inputName(input: string): string {
  return input.endsWith(SECRET_MARK) ? input.slice(0, -SECRET_MARK.length) : input;
}

/**
 * How a value the teacher kept as typed is written in a step: `Type the text "…".`, never the
 * older `Type "…".`, so a skill whose steps still hold that form is one nobody decided about.
 */
function fixedText(text: string): string {
  return `the text ${JSON.stringify(text)}`;
}

/** The marker upstream writes in place of protected input: no value of the teacher's. */
const UPSTREAM_REDACTED = "[redacted input]";
/** The two step forms upstream wrote typed and pasted text in, verbatim. */
const UPSTREAM_TYPED = /^Type ("(?:[^"\\]|\\.)*")\.$/;
const UPSTREAM_PASTED = /^Paste or type: (.+)\.$/;
const PLACEHOLDER_NUMBER = /\{\{value (\d+)\}\}/g;

/** The text an upstream step typed or pasted verbatim, or null for any other step. */
function upstreamLiteral(step: string): string | null {
  const typed = step.match(UPSTREAM_TYPED)?.[1];
  if (typed !== undefined) {
    let text: unknown;
    try {
      text = JSON.parse(typed);
    } catch {
      return null;
    }
    return typeof text === "string" && text && text !== UPSTREAM_REDACTED ? text : null;
  }
  const pasted = step.match(UPSTREAM_PASTED)?.[1];
  return pasted && pasted !== UPSTREAM_REDACTED ? pasted : null;
}

/**
 * The values a skill saved by an older release keeps verbatim in its steps (`Type "…".` and
 * `Paste or type: ….`, read by their form alone), each step given a `{{value N}}` placeholder
 * numbered after any the steps hold, so `applyValueDecisions` decides about them as about a
 * draft's. None for a skill with no such step.
 */
export function savedSkillLiterals(playbook: SkillPlaybook): {
  playbook: SkillPlaybook;
  values: TeachTypedValue[];
} {
  let next = Math.max(
    0,
    ...playbook.steps.flatMap((step) =>
      [...step.matchAll(PLACEHOLDER_NUMBER)].map((match) => Number(match[1])),
    ),
  );
  const values: TeachTypedValue[] = [];
  const steps = playbook.steps.map((step) => {
    const text = upstreamLiteral(step);
    if (text === null) return step;
    next += 1;
    const placeholder = placeholderOf(next);
    values.push({ placeholder, text, secret: false });
    return `Type ${placeholder}.`;
  });
  return { playbook: values.length ? { ...playbook, steps } : playbook, values };
}

/** The stable code of a skill that no longer exists (deleted): final, never retried. */
export const TEACH_SKILL_GONE = "teach_skill_gone";

/** The stable code of a save or test that gives two different values one name. */
export const TEACH_NAME_TAKEN = "teach_name_taken";

/** Whether two values are one: the same text, known for both. */
function sameValue(a: TeachTypedValue, b: TeachTypedValue): boolean {
  return a.text !== null && a.text === b.text && a.secret === b.secret;
}

/**
 * Applies the teacher's decision to each typed value: an input the bot fills on each run (hidden
 * ones typed from a saved login, never asked for in chat), text kept in the steps, or the steps
 * that type it removed. A value with no decision is an input named `value_N`. A protected value
 * stays secret whatever is chosen, and one without text is never kept as text. Values the steps
 * no longer hold are left alone. Two values share a name only when they are the same text;
 * otherwise the save is refused (`TEACH_NAME_TAKEN`) rather than merging them. The inputs already
 * listed (the goal, ones added by hand) stay, without the draft's `value N` labels; a named input
 * follows unless one of that name is already listed, which it then marks secret if it is.
 */
export function applyValueDecisions(
  playbook: SkillPlaybook,
  values: TeachTypedValue[],
  decisions: Record<string, TeachValueDecision | undefined>,
): SkillPlaybook {
  let steps = [...playbook.steps];
  const variables = new Map<string, { value: TeachTypedValue; secret: boolean }>();
  values.forEach((value, index) => {
    // A value whose steps were edited away is no input.
    if (!steps.some((step) => step.includes(value.placeholder))) return;
    const decision = decisions[value.placeholder] ?? { action: "variable", name: "" };
    if (decision.action === "remove") {
      steps = steps.filter((step) => !step.includes(value.placeholder));
      return;
    }
    if (decision.action === "fixed") {
      if (value.secret || value.text === null) {
        throw new ClientError("BAD_REQUEST", "This value cannot be kept in the skill");
      }
      steps = steps.map((step) => step.replaceAll(value.placeholder, fixedText(value.text!)));
      return;
    }
    const name = teachInputName(decision.name) || `value_${index + 1}`;
    const secret = value.secret || decision.action === "hidden";
    const named = variables.get(name);
    if (named && !sameValue(named.value, value)) {
      throw new ClientError("BAD_REQUEST", "Each name can be used once.", TEACH_NAME_TAKEN);
    }
    variables.set(name, { value, secret: (named?.secret ?? false) || secret });
    steps = steps.map((step) => step.replaceAll(value.placeholder, `{{${name}}}`));
  });
  const kept = playbook.inputs
    .filter((input) => !PLACEHOLDER_LABEL.test(input))
    .map((input) => {
      const name = inputName(input);
      return variables.get(name)?.secret ? inputLabel(name, true) : input;
    });
  const listed = new Set(kept.map(inputName));
  const added = [...variables]
    .filter(([name]) => !listed.has(name))
    .map(([name, { secret }]) => inputLabel(name, secret));
  return { ...playbook, inputs: [...kept, ...added], steps: steps.length ? steps : [DEFAULT_STEP] };
}

/** The `{{name}}` inputs the steps use, in order, and whether `inputs` marks each secret. */
function stepInputs(playbook: SkillPlaybook): Array<{ name: string; secret: boolean }> {
  const names = new Set<string>();
  for (const step of playbook.steps) {
    for (const match of step.matchAll(INPUT_IN_STEP)) names.add(match[1]!.trim());
  }
  return [...names].map((name) => ({
    name,
    secret: playbook.inputs.includes(inputLabel(name, true)),
  }));
}

/**
 * Upstream's run prompt, plus how to fill the steps' inputs when they have any, and the values
 * given for this run. A secret input's value is never written into the prompt.
 */
export function formatSkillRunPrompt(
  name: string,
  playbook: SkillPlaybook,
  test = false,
  values?: Record<string, string>,
): string {
  const prompt = [
    upstreamFormatSkillRunPrompt(name, playbook, test),
    playbook.steps.some((step) => QUOTED_CLICK.test(step)) ? SKILL_CLICK_TARGETS_NOTE : "",
  ]
    .filter(Boolean)
    .join("\n");
  const inputs = stepInputs(playbook);
  if (!inputs.length) return prompt;
  const given = inputs.flatMap((input) => {
    const value = values?.[input.name];
    return !input.secret && value !== undefined ? [[input.name, value] as [string, string]] : [];
  });
  return [prompt, skillInputsInstruction(inputs), given.length ? skillGivenInputs(given) : ""]
    .filter(Boolean)
    .join("\n");
}

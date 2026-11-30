import type { AgentRuntimeEvent } from "@rakazo/adapter-kit";
import { deadlineSignal, retry } from "@rakazo/core";
import { recordUsage } from "@rakazo/db";
import type { Run, SpokenBriefingDeps } from "./dozo-spoken-briefing-work.js";
import { SCRIPT_TIMEOUT_MS, textOnly } from "./dozo-spoken-briefing-work.js";
import {
  BRIEFING_MAX_LINES,
  BRIEFING_MAX_SPOKEN_CHARS,
  spokenBriefingInstructions,
} from "./dozo-spoken-briefing.prompt.js";
import { HostedModelCreditsRequiredError } from "./models/credits/model-credit-observer.js";

// The script of a briefing: the model call that writes it and the reading of its lines
// (dozo-spoken-briefing.ts).

export type BriefingLine = { speaker: "A" | "B"; text: string };

/**
 * The script's lines in order, up to the line and spoken-length caps; a line past the length cap
 * ends the script there. Empty unless both hosts speak.
 */
export function parseBriefingScript(text: string): BriefingLine[] {
  const lines: BriefingLine[] = [];
  let spoken = 0;
  for (const raw of text.split("\n")) {
    const match = /^\s*\**([AB])\**\s*:\s*(.+)$/.exec(raw);
    const line = match?.[2]?.replace(/[*_`#]/g, "").trim();
    if (!match || !line) continue;
    if (lines.length === BRIEFING_MAX_LINES || spoken + line.length > BRIEFING_MAX_SPOKEN_CHARS)
      break;
    spoken += line.length;
    lines.push({ speaker: match[1] as "A" | "B", text: line });
  }
  const speakers = new Set(lines.map((line) => line.speaker));
  return speakers.size === 2 ? lines : [];
}

type UsageEvent = Extract<AgentRuntimeEvent, { type: "usage" }>;
/**
 * The runtime's own failure text. Copied from `apps/api/src/calls/speech-summary.ts` and the
 * learning review, which read a tool-less call the same way (the text is pi-runtime-errors.ts').
 */
const RUNTIME_FAILURE = /^(?:I hit a problem:|Unknown model )/i;

class ScriptCallFailed extends Error {
  override readonly name = "ScriptCallFailed";
}

/** One tool-less call on the routine's bot's model, counted as setup work of the routine's run. */
export async function writeScript(
  deps: SpokenBriefingDeps,
  run: Run,
  prompt: string,
  signal: AbortSignal,
): Promise<BriefingLine[] | null> {
  const scope = { userId: run.userId, spaceId: run.spaceId, botId: run.botId };
  const operationId = `spoken-briefing:${run.id}`;
  const record = async (event: UsageEvent) => {
    await recordUsage(deps.prisma, event, {
      ...scope,
      runId: run.id,
      operationId,
      operationKind: "setup",
    });
  };
  // No capability names a tool-less call; compaction is one, and the spoken summary
  // (speech-summary.ts) and the learning review ask this same capability for theirs.
  if (!deps.runtime.describe().capabilities.compaction) return null;
  const model = await deps.resolveModel(scope);
  let text = "";
  for await (const event of deps.runtime.run(
    {
      botId: run.botId,
      threadId: operationId,
      runId: operationId,
      usageOperationKind: "setup",
      onUsage: record,
      prompt,
      instructions: spokenBriefingInstructions(),
      history: [],
      tools: [],
      model: { ...model, thinkingLevel: "off" },
      allowSilentEmpty: true,
    },
    {
      operationId,
      traceId: operationId,
      ...scope,
      signal: deadlineSignal(SCRIPT_TIMEOUT_MS, signal),
    },
  )) {
    if (event.type === "usage" && !event.accounted) await record(event);
    if (event.type === "done" && event.text) text = event.text.trim();
  }
  if (RUNTIME_FAILURE.test(text)) throw new ScriptCallFailed("spoken briefing script call failed");
  return parseBriefingScript(text);
}

/** Any model failure but a refusal for credits is worth another try. */
export const transientModel = (error: unknown) =>
  !(error instanceof HostedModelCreditsRequiredError);

/** The script, its transient failures tried again; null, logged, once the tries are used up. */
export async function scriptOrNone(
  write: () => Promise<BriefingLine[] | null>,
  options: Parameters<typeof retry>[1],
  runId: string,
): Promise<BriefingLine[] | null> {
  try {
    return await retry(write, options);
  } catch (error) {
    textOnly(runId, "script", error);
    return null;
  }
}

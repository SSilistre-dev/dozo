import type { AgentDecision } from "../dozo-agent.js";

// What the card shows for an ACP permission request, and the option the answer selects.

/** The tool kinds ACP names; anything else is shown as "other". */
const TOOL_KINDS = new Set([
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
]);

/** A permission request as the card shows it: what the agent says it will do, and on what. */
export function acpApproval(
  name: string,
  params: Record<string, unknown>,
): { summary: string; detail?: string } {
  const call = (params.toolCall ?? {}) as {
    title?: unknown;
    kind?: unknown;
    locations?: { path?: unknown }[];
    rawInput?: unknown;
  };
  const paths = (call.locations ?? []).flatMap((place) =>
    typeof place.path === "string" ? [place.path] : [],
  );
  const input = call.rawInput === undefined ? undefined : JSON.stringify(call.rawInput);
  const detail = [typeof call.title === "string" ? call.title : undefined, ...paths, input]
    .filter(Boolean)
    .join("\n");
  const kind = typeof call.kind === "string" && TOOL_KINDS.has(call.kind) ? call.kind : "other";
  return { summary: `${name} asks before it goes on (${kind}).`, ...(detail ? { detail } : {}) };
}

/**
 * The option the person's answer selects: the one that allows only this time, or the one that
 * declines only this time. An option that allows or declines for good is never chosen; with no
 * one-time option the request is cancelled.
 */
export function acpOutcome(params: Record<string, unknown>, decision: AgentDecision) {
  const options = Array.isArray(params.options)
    ? (params.options as { optionId?: unknown; kind?: unknown }[])
    : [];
  const kind = decision === "accept" ? "allow_once" : "reject_once";
  const option = options.find((entry) => entry.kind === kind && typeof entry.optionId === "string");
  return option
    ? { outcome: { outcome: "selected", optionId: option.optionId } }
    : { outcome: { outcome: "cancelled" } };
}

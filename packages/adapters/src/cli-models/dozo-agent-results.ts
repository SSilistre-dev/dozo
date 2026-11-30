import type { AgentRunRequest } from "@rakazo/adapter-kit";
import type { AgentDecision } from "./dozo-agent-types.js";
import { ALLOW_ONCE } from "./dozo-agent-types.js";

// What agent mode reads out of a run's request and a tool's result.

/** The conversation so far, for the turn of a run that starts a new agent process. */
export function agentInput(request: AgentRunRequest): string {
  const earlier = request.history
    .filter((entry) => entry.role !== "system" && entry.content.trim())
    .map(
      (entry) => `${entry.role === "user" ? (entry.speaker ?? "User") : "You"}: ${entry.content}`,
    );
  if (!earlier.length) return request.prompt;
  return `Earlier in this conversation:\n${earlier.join("\n\n")}\n\nNow:\n${request.prompt}`;
}

/** The person's answer to an approval card, read only from the card's own offered actions. */
export function decisionFrom(request: AgentRunRequest): AgentDecision {
  const answer = request.resumeToolResult?.content.map((part) => part.text).join("");
  return answer === ALLOW_ONCE ? "accept" : "decline";
}

export function isPause(result: unknown): boolean {
  if (!result || typeof result !== "object") return false;
  const details = (result as { kind?: unknown; details?: { approval?: unknown; secret?: unknown } })
    .details;
  return (
    (result as { kind?: unknown }).kind === "agent_tool_result" &&
    (details?.approval === "paused" || details?.secret === "paused")
  );
}

/** A tool result as the text the agent reads. */
export function toolResultText(result: unknown): string {
  const content = (result as { content?: unknown } | null)?.content;
  if (Array.isArray(content)) {
    const text = content
      .map((part) => (part && typeof part === "object" && "text" in part ? String(part.text) : ""))
      .filter(Boolean)
      .join("\n");
    if (text) return text;
  }
  return typeof result === "string" ? result : JSON.stringify(result ?? null);
}

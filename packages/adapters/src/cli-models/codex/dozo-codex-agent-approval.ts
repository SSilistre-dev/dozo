import type { AgentDecision } from "../dozo-agent.js";
import type { RpcMessage } from "../dozo-agent-rpc.js";

// What Codex's approval requests show on the card, and the answer each one takes.

/** The approval a server request asks for, as the card shows it; undefined for anything else. */
export function codexApproval(
  message: RpcMessage,
  files: readonly string[] = [],
): { summary: string; detail?: string } | undefined {
  const params = message.params ?? {};
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  const lines = (...parts: (string | undefined)[]) => {
    const detail = parts.filter(Boolean).join("\n");
    return detail ? { detail } : {};
  };
  // What Codex asked for goes in the detail, shown as plain text, never as formatted prose.
  if (message.method === "item/commandExecution/requestApproval")
    return {
      summary: "Codex wants to run a command.",
      ...lines(text(params.command), text(params.cwd) && `in ${params.cwd}`, text(params.reason)),
    };
  if (message.method === "item/fileChange/requestApproval")
    return {
      summary: "Codex wants to change files.",
      ...lines(
        ...files,
        text(params.grantRoot) && `and anything under ${params.grantRoot}`,
        text(params.reason),
      ),
    };
  if (message.method === "item/permissions/requestApproval")
    return {
      summary: "Codex asks for more access.",
      ...lines(text(params.reason), JSON.stringify(params.permissions ?? {})),
    };
  if (message.method === "mcpServer/elicitation/request")
    return { summary: "Codex asks to go on with a tool.", ...lines(text(params.message)) };
  return undefined;
}

/** The answer Codex takes for a request: allowed once, or declined. Never for the session. */
export function codexAnswer(
  method: string,
  params: Record<string, unknown>,
  decision: AgentDecision,
) {
  if (method === "item/permissions/requestApproval")
    return {
      permissions: decision === "accept" ? (params.permissions ?? {}) : {},
      scope: "turn",
    };
  if (method === "mcpServer/elicitation/request") return { action: decision };
  return { decision };
}

import { pollUntil } from "@rakazo/core";
import type { AgentDriver, AgentSession, AgentSessionEvent } from "../dozo-agent.js";
import { startAgentBridge } from "../dozo-agent-bridge.js";
import type { RpcMessage } from "../dozo-agent-rpc.js";
import { AgentProcess, EXITED, loginShellEnv } from "../dozo-agent-rpc.js";
import type { LocalCliHost } from "../dozo-cli-driver.js";
import { acpApproval, acpOutcome } from "./dozo-acp-agent-approval.js";
import type { AcpAgentEntry } from "./dozo-acp-agent-handshake.js";
import {
  ACP_SIGNED_OUT,
  initialize,
  newSession,
  onPath,
  UncheckedAgent,
} from "./dozo-acp-agent-handshake.js";

export { acpApproval, acpOutcome } from "./dozo-acp-agent-approval.js";
export type { AcpAgentEntry } from "./dozo-acp-agent-handshake.js";
export { ACP_SIGNED_OUT, ACP_UNCHECKED } from "./dozo-acp-agent-handshake.js";

const BRIDGE_WAIT_MS = 15_000;
const BRIDGE_POLL_MS = 100;

const STOP_TEXT: Record<string, string | undefined> = {
  end_turn: undefined,
  max_tokens: undefined,
  max_turn_requests: undefined,
  refusal: "refused to go on.",
  cancelled: "stopped the turn.",
};

function acpSession(
  { agent, requests }: Started,
  entry: AcpAgentEntry,
  sessionId: string,
  instructions: string,
): AgentSession {
  /** The protocol has no place for the bot's instructions: the first turn carries them. */
  let lead = instructions.trim() ? `Instructions:\n${instructions.trim()}\n\n` : "";
  /** Permission requests the agent waits on, by the id the card's answer names. */
  const waiting = new Map<string, { id: number | string; params: Record<string, unknown> }>();
  const session: AgentSession = {
    turn(input) {
      const queue: AgentSessionEvent[] = [];
      let wake: (() => void) | undefined;
      const push = (event: AgentSessionEvent) => {
        queue.push(event);
        wake?.();
      };
      const sent = lead;
      lead = "";
      // A permission of this session, asked during this turn and not asked already, reaches the card.
      requests.permission = (id, params) => {
        if (params.sessionId !== sessionId || waiting.has(String(id))) return false;
        waiting.set(String(id), { id, params });
        push({ type: "approval", id: String(id), ...acpApproval(entry.name, params) });
        return true;
      };
      const stop = agent.on((message: RpcMessage) => {
        const params = message.params ?? {};
        if (message.method === EXITED)
          return push({ type: "failed", message: `${entry.name} stopped.` });
        if (message.method !== "session/update" || params.sessionId !== sessionId) return;
        const update = (params.update ?? {}) as {
          sessionUpdate?: unknown;
          content?: { type?: unknown; text?: unknown };
          title?: unknown;
        };
        if (
          update.sessionUpdate === "agent_message_chunk" &&
          typeof update.content?.text === "string"
        )
          return push({ type: "text", text: update.content.text });
        if (update.sessionUpdate === "tool_call" && typeof update.title === "string")
          return push({ type: "activity", text: update.title });
      });
      agent
        .request<{ stopReason?: unknown }>(
          "session/prompt",
          {
            sessionId,
            prompt: [{ type: "text", text: `${sent}${input}` }],
          },
          null,
        )
        .then((answer) => {
          const reason = typeof answer.stopReason === "string" ? answer.stopReason : "";
          const said =
            reason in STOP_TEXT ? STOP_TEXT[reason] : `ended the turn (${reason || "unknown"}).`;
          push(said ? { type: "failed", message: `${entry.name} ${said}` } : { type: "done" });
        })
        .catch((error: Error) => push({ type: "failed", message: error.message }));
      return {
        async *[Symbol.asyncIterator]() {
          try {
            for (;;) {
              const event = queue.shift();
              if (!event) {
                await new Promise<void>((resolve) => {
                  wake = resolve;
                });
                wake = undefined;
                continue;
              }
              yield event;
              if (event.type === "done" || event.type === "failed") return;
            }
          } finally {
            stop();
            requests.permission = undefined;
          }
        },
      };
    },
    async answer(id, decision) {
      const request = waiting.get(id);
      waiting.delete(id);
      if (request) agent.respond(request.id, { result: acpOutcome(request.params, decision) });
    },
    async interrupt() {
      agent.notify("session/cancel", { sessionId });
      // Every permission still waiting is answered as cancelled, as the protocol asks.
      for (const [id, request] of waiting) {
        waiting.delete(id);
        agent.respond(request.id, { result: { outcome: { outcome: "cancelled" } } });
      }
    },
    close: () => agent.close(),
  };
  return session;
}

/** An agent process, with where its permission requests go while a turn waits for them. */
interface Started {
  agent: AgentProcess;
  requests: { permission?: (id: number | string, params: Record<string, unknown>) => boolean };
}

/**
 * Answers every request the agent sends, from its start: a file, terminal or other client method
 * was not offered, and a permission request outside a turn, of another session or asked twice is
 * cancelled. Only one the turn takes reaches the person.
 */
function answeringRequests(agent: AgentProcess): Started {
  const requests: Started["requests"] = {};
  agent.on((message: RpcMessage) => {
    if (message.id === undefined || !message.method) return;
    if (message.method !== "session/request_permission")
      return agent.respond(message.id, {
        error: { code: -32601, message: "Dozo does not offer this." },
      });
    if (requests.permission?.(message.id, message.params ?? {})) return;
    agent.respond(message.id, { result: { outcome: { outcome: "cancelled" } } });
  });
  return { agent, requests };
}

/** Waits until the agent has listed Dozo's tools through the bridge. */
function bridgeListed(listed: () => boolean, timeoutMs: number): Promise<boolean> {
  return pollUntil(listed, {
    intervalMs: BRIDGE_POLL_MS,
    timeoutMs,
    onTimeout: () => false,
  });
}

export function acpAgentDriver(
  entry: AcpAgentEntry,
  options: { bridgeWaitMs?: number } = {},
): AgentDriver {
  const begin = async (host: LocalCliHost, cwd: string) =>
    answeringRequests(
      AgentProcess.start(
        entry.name,
        entry.command,
        entry.args,
        host,
        cwd,
        await loginShellEnv(entry.envNames ?? [], host),
      ),
    );
  return {
    provider: entry.provider,
    name: entry.name,
    command: entry.command,
    ...(entry.termsRisk ? { termsRisk: true as const } : {}),
    ...(entry.downloadUrl ? { downloadUrl: entry.downloadUrl } : {}),
    installed: (host) => onPath(entry.command, host),
    async selfTest(host, workDir) {
      if (!(await onPath(entry.command, host)))
        return `${entry.name} is not installed on this computer.`;
      const bridge = await startAgentBridge();
      const { agent } = await begin(host, workDir);
      try {
        await initialize(agent, entry);
        await newSession(agent, entry, { cwd: workDir, bridge: bridge.launch });
        if (!(await bridgeListed(bridge.listed, options.bridgeWaitMs ?? BRIDGE_WAIT_MS)))
          return `${entry.name} could not reach Dozo's tools.`;
        return undefined;
      } catch (error) {
        if (
          error instanceof UncheckedAgent ||
          (error as Error).message === ACP_SIGNED_OUT(entry.name)
        )
          return (error as Error).message;
        return `${entry.name} did not start as an ACP agent as expected.`;
      } finally {
        agent.close();
        await bridge.close();
      }
    },
    async start(options) {
      const started = await begin(options.host, options.cwd);
      try {
        await initialize(started.agent, entry);
        const sessionId = await newSession(started.agent, entry, options);
        return acpSession(started, entry, sessionId, options.instructions);
      } catch (error) {
        started.agent.close();
        throw error;
      }
    },
  };
}

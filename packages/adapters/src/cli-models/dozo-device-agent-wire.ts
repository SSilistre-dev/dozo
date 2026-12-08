import type { AgentRunRequest } from "@rakazo/adapter-kit";
import { redactSecrets, retry } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import type { HostComputerRequest } from "../computers/host/host-computer-protocol.js";
import { UserDeviceOfflineError } from "../computers/host/user-device-gateway.js";
import { AGENT_DEVICE_LIMITS, agentTurnRequest } from "../dozo-agent-device-protocol.js";
import { AGENT_OWN_MODEL, agentInput } from "./dozo-agent.js";
import type { DeviceAgentGateway } from "./dozo-device-agent-access.js";
import { driverFor } from "./dozo-device-agent-access.js";

// What a turn on a computer says and asks, apart from its stream: the request it sends, the short
// requests that stop it or hand back a tool result, and the checkpoint a pause leaves
// (dozo-device-agent.ts).

const DEVICE_TOO_LARGE_ERROR = "This conversation is too large to send to your computer.";
export const STOP_WAIT_MS = 10_000;
/** What a computer's own words may take in the chat and the error line. */
const DEVICE_TEXT_LIMIT = 300;

/** A tool result as the computer takes it: cut, with a note, when it is longer than it reads. */
export function boundedResult(text: string): string {
  const limit = AGENT_DEVICE_LIMITS.toolResult;
  return text.length <= limit ? text : `${text.slice(0, limit - 40)}\n[result cut: too long]`;
}

/** The request a turn sends, as the schema reads it: what the computer gets is the parse output. */
export function turnRequest(
  request: AgentRunRequest,
  agent: string,
  resumed: boolean,
  askInChat: boolean,
) {
  // What the run knows to be secret never reaches the computer in the clear, history included.
  const secrets = request.secrets ?? [];
  const parsed = agentTurnRequest.safeParse({
    method: "agentTurn",
    runId: request.runId,
    botId: request.botId,
    agent,
    ...(request.model.id === AGENT_OWN_MODEL ? {} : { model: request.model.id }),
    instructions: redactSecrets(request.instructions, secrets),
    input: redactSecrets(resumed ? request.prompt : agentInput(request), secrets),
    tools: offeredTools(request),
    ...(askInChat ? { askInChat: true } : {}),
  });
  if (!parsed.success) {
    // A size the computer would not take is the person's to cut down; anything else is a fault here.
    const size = parsed.error.issues.some((issue) =>
      ["instructions", "input", "tools"].includes(String(issue.path[0])),
    );
    if (size) throw new Error(DEVICE_TOO_LARGE_ERROR);
    getLogger().error("agent turn request refused", {
      fields: parsed.error.issues.map((issue) => issue.path.join(".")),
    });
    throw new Error(`${driverFor(agent).name} on your computer stopped.`);
  }
  return parsed.data;
}

/** The bot's tools the agent is offered; a name the agent could not call back is left out. */
export function offeredTools(request: AgentRunRequest) {
  if (!request.executeTool) return [];
  return request.tools
    .filter((tool) => /^[A-Za-z0-9_.-]{1,128}$/.test(tool.name))
    .map(({ name, description, inputSchema }) => ({
      name,
      description: description.slice(0, 16 * 1024),
      inputSchema,
    }));
}

/**
 * One short request to the computer, drained to its end. Only a stop may be tried again, on a lost
 * connection: it is safe to repeat, where the app answers a tool result it already has with an
 * error.
 */
export async function sendShort(
  gateway: DeviceAgentGateway,
  userId: string,
  deviceId: string,
  request: HostComputerRequest,
  signal: AbortSignal,
) {
  await retry(
    async () => {
      for await (const _ of gateway.request<unknown>(userId, request, signal, deviceId)) {
        // Its answer is only `done`.
      }
    },
    {
      attempts: request.method === "agentStop" ? 3 : 1,
      delayMs: 250,
      signal,
      retryable: (error) => error instanceof UserDeviceOfflineError || isDisconnect(error),
    },
  );
}

/**
 * What the run keeps, saved by the executor with a person's pause, so the attempt that goes on
 * after their answer knows the agent already ran on the computer, in whichever process it opens.
 * It is a checkpoint in the executor's own format (so it survives its checks) with nothing in it:
 * only this runtime reads it, and a run that is resumed never reaches the model runtime.
 */
const CHECKPOINT_MARK = 1;
/** The pause was the agent's own question, put to the chat: its id is the pending call's. */
const QUESTION_MARK = 2;
export function pauseCheckpoint(request: AgentRunRequest, callId: string, question = false) {
  return JSON.stringify({
    version: 1,
    systemPrompt: "",
    provider: request.model.provider,
    model: request.model.id,
    pendingToolCallId: callId,
    messages: [],
    dozoDeviceAgent: question ? QUESTION_MARK : CHECKPOINT_MARK,
  });
}
function savedPause(request: AgentRunRequest) {
  if (!request.turnCheckpoint) return undefined;
  try {
    const saved = JSON.parse(request.turnCheckpoint);
    return saved?.dozoDeviceAgent === CHECKPOINT_MARK || saved?.dozoDeviceAgent === QUESTION_MARK
      ? (saved as { dozoDeviceAgent: number; pendingToolCallId: unknown })
      : undefined;
  } catch {
    return undefined;
  }
}
export function pausedBefore(request: AgentRunRequest): boolean {
  return savedPause(request) !== undefined;
}
/** The id of the agent's question the run paused on, when it paused on one. */
export function pausedOnQuestion(request: AgentRunRequest): string | undefined {
  const saved = savedPause(request);
  return saved?.dozoDeviceAgent === QUESTION_MARK && typeof saved.pendingToolCallId === "string"
    ? saved.pendingToolCallId
    : undefined;
}

/** What a computer says in its own words: one short line, its owner's home folder cut to `~`. */
export function deviceText(text: string, limit = DEVICE_TEXT_LIMIT): string {
  const line = text
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\/(?:Users|home)\/(?:[^/]+(?=\/)|\S+)|\/root\b/g, "~")
    .replace(/[A-Za-z]:\\Users\\(?:[^\\]+(?=\\)|\S+)/g, "~");
  return line.length > limit ? `${line.slice(0, limit - 1)}\u2026` : line;
}

/** What a question on a computer names, for its card: each line as `deviceText` has it. */
export function deviceDetail(text: string): string {
  return text
    .split("\n")
    .map((line) => deviceText(line, AGENT_DEVICE_LIMITS.question))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const isDisconnect = (error: unknown) =>
  error instanceof Error && /disconnected/i.test(error.message);

import type { AgentRunRequest, AgentRuntimeEvent } from "@rakazo/adapter-kit";
import { isTimeoutError, redactSecrets, withAbort } from "@rakazo/core";
import { bestEffort, getLogger } from "@rakazo/logging";
import { UserDeviceOfflineError } from "../computers/host/user-device-gateway.js";
import type { AgentTurnFrame } from "../dozo-agent-device-protocol.js";
import {
  agentAnswerRequest,
  agentStopRequest,
  agentToolResultRequest,
  agentTurnFrame,
} from "../dozo-agent-device-protocol.js";
import { maxToolCallsPerTurn } from "../runtime/pi/tools/pi-runtime-tools.js";
import {
  AGENT_BRIDGE_PAUSED,
  AGENT_INTERRUPTED_ERROR,
  isPause,
  toolResultText,
} from "./dozo-agent.js";
import { decisionFrom } from "./dozo-agent-results.js";
import { ALLOW_ONCE, DECLINE } from "./dozo-agent-types.js";
import { accountError } from "./dozo-cli-providers.js";
import type { DeviceAgentGateway } from "./dozo-device-agent-access.js";
import { driverFor } from "./dozo-device-agent-access.js";
import {
  boundedResult,
  deviceDetail,
  deviceText,
  isDisconnect,
  offeredTools,
  pauseCheckpoint,
  pausedOnQuestion,
  STOP_WAIT_MS,
  sendShort,
  turnRequest,
} from "./dozo-device-agent-wire.js";

// One turn on the person's computer: its frames are read here and become the run's events, and the
// bot's tools are run for the agent (dozo-device-agent.ts).

/** Shown in the chat when the person did not answer on the computer in time. */
export const DEVICE_APPROVAL_EXPIRED_TEXT = "Approval was pending on your computer.";
/** What one turn may take from a computer: past these the turn is cut and the agent stopped. */
const MAX_TURN_FRAMES = 20_000;
const MAX_TURN_TEXT = 8 * 1024 * 1024;
/** The turn's calls of the bot's tools, where the deployment sets no fuse of its own. */
const DEFAULT_MAX_TOOL_CALLS = 200;

/** The turns being served here, so a stop from outside reaches the computer. */
export const active = new Map<string, () => Promise<void>>();

export async function* turnOnDevice(
  gateway: DeviceAgentGateway,
  userId: string,
  deviceId: string,
  resumed: boolean,
  askInChat: boolean,
  request: AgentRunRequest,
  signal: AbortSignal | undefined,
): AsyncGenerator<AgentRuntimeEvent, "done" | "paused" | "offline"> {
  const driver = driverFor(request.model.provider);
  const stopped = `${driver.name} on your computer stopped.`;
  const ids = { runId: request.runId, botId: request.botId };
  // After a pause on the agent's own question, the computer gets only the card's answer, and the
  // turn it held goes on: the answer is read from the card's own actions (`decisionFrom`).
  const question = pausedOnQuestion(request);
  const turn = question
    ? agentAnswerRequest.parse({
        ...ids,
        method: "agentAnswer",
        id: question,
        allow: decisionFrom(request) === "accept",
      })
    : turnRequest(request, request.model.provider, resumed, askInChat);
  const sent = new Set(offeredTools(request).map((tool) => tool.name));
  const secrets = request.secrets ?? [];
  const maxCalls = maxToolCallsPerTurn() || DEFAULT_MAX_TOOL_CALLS;
  const stream = new AbortController();
  const stopSignal = () => AbortSignal.timeout(STOP_WAIT_MS);
  const stop = () =>
    sendShort(
      gateway,
      userId,
      deviceId,
      agentStopRequest.parse({ ...ids, method: "agentStop" }),
      stopSignal(),
    );
  // Stopped from outside (the runtime told to abort the run): the computer is told once, the
  // stream is let go, and this attempt ends quietly, as a cancelled run does.
  let stoppedFromOutside = false;
  active.set(request.runId, async () => {
    stoppedFromOutside = true;
    stream.abort();
    await stop();
  });
  const abort = () => stream.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  let started = false;
  let frameCount = 0;
  let textSize = 0;
  const calls = new Set<string>();
  let stopAtEnd = true;
  let anyText = false;
  try {
    // The agent reads what it reads, and asks the bot's tools for more: the run is one that took in
    // outside content from before the turn leaves, with the protections that go with it.
    await request.readOutsideContent?.();
    const frames = gateway
      .request<unknown>(userId, turn, stream.signal, deviceId)
      [Symbol.asyncIterator]();
    for (;;) {
      // No time limit of its own: a lost connection ends the stream with an error (the gateway
      // pings the computer), and the protocol's own limit ends a whole turn (AGENT_TURN_DEADLINE_MS).
      let step: IteratorResult<unknown>;
      try {
        step = await withAbort(frames.next(), stream.signal);
      } catch (error) {
        if (signal?.aborted || stoppedFromOutside) return "done";
        if (error instanceof UserDeviceOfflineError && !started) {
          // On the attempt that goes on after a pause the agent already ran: no backup.
          if (resumed) throw new Error(AGENT_INTERRUPTED_ERROR);
          stopAtEnd = false;
          return "offline";
        }
        // A lost connection never falls back: the agent may have done part of its work.
        if (isDisconnect(error) || isTimeout(error)) {
          stopAtEnd = false;
          throw new Error(AGENT_INTERRUPTED_ERROR);
        }
        throw error;
      }
      // Nothing after the turn's end is read: the loop is left at `done`, and the stream closed.
      if (step.done) throw new Error(AGENT_INTERRUPTED_ERROR);
      const parsed = agentTurnFrame.safeParse(step.value);
      if (!parsed.success) {
        getLogger().warn("agent turn frame refused", {
          fields: parsed.error.issues.map((issue) => issue.path.join(".")),
        });
        throw new Error(stopped);
      }
      const frame: AgentTurnFrame = parsed.data;
      frameCount += 1;
      if (frame.type === "text") textSize += frame.text.length;
      if (frameCount > MAX_TURN_FRAMES || textSize > MAX_TURN_TEXT)
        throw new Error(AGENT_INTERRUPTED_ERROR);
      if (frame.type === "started") started = true;
      else if (frame.type === "text") {
        anyText = true;
        yield { type: "text", text: frame.text };
      } else if (frame.type === "activity")
        yield { type: "progress", text: deviceText(frame.text) };
      else if (frame.type === "approvalWaiting")
        yield { type: "progress", text: deviceText(frame.summary) };
      else if (frame.type === "approvalAsk") {
        // Only a running agent asks, and only a turn that said it takes questions in the chat.
        if (!started || !askInChat) throw new Error(AGENT_INTERRUPTED_ERROR);
        // The computer holds the turn; the run waits for the person's answer on the card, and the
        // attempt after it, in whichever process, sends it (`agentAnswer`).
        const executionId = `${request.runId}:${frame.id}`;
        await request.onCheckpoint?.(() => pauseCheckpoint(request, frame.id, true), executionId);
        stopAtEnd = false;
        const detail = deviceDetail(frame.detail);
        yield {
          type: "ask",
          executionId,
          text: deviceText(frame.summary),
          ...(detail ? { detail } : {}),
          actions: [
            { id: "allow-once", label: ALLOW_ONCE },
            { id: "decline", label: DECLINE },
          ],
        };
        return "paused";
      } else if (frame.type === "approvalExpired") {
        yield { type: "text", text: `${anyText ? "\n\n" : ""}${DEVICE_APPROVAL_EXPIRED_TEXT}` };
        anyText = true;
      } else if (frame.type === "limit")
        // The one frame the model pool's account words come from (accountError).
        throw new Error(accountError(driver, { limit: { resetsAt: frame.resetsAt } }, stopped));
      else if (frame.type === "failed") {
        // Its words are the person's to read, never the error line the pool classifies.
        yield { type: "text", text: `${anyText ? "\n\n" : ""}${deviceText(frame.message)}` };
        throw new Error(stopped);
      } else if (frame.type === "done") {
        yield { type: "done" };
        return "done";
      } else {
        // The agent calls one of the bot's tools: once for each call id, only a listed one, and
        // only so many in one turn.
        // A call before the agent said it started is not one a running agent made.
        if (!started || calls.size >= maxCalls) throw new Error(AGENT_INTERRUPTED_ERROR);
        const repeated = calls.has(frame.callId);
        calls.add(frame.callId);
        const runs = !repeated && sent.has(frame.name) && request.executeTool;
        // Saved with the person's pause, if this call makes one (the executor reads it then).
        if (runs)
          await request.onCheckpoint?.(
            () => pauseCheckpoint(request, frame.callId),
            `${request.runId}:${frame.callId}`,
          );
        const result = runs
          ? await runTool(request, frame, signal)
          : {
              text: repeated
                ? "This call was already made."
                : `${frame.name} is not one of this bot's tools.`,
              isError: true,
              pause: false,
            };
        try {
          await sendShort(
            gateway,
            userId,
            deviceId,
            agentToolResultRequest.parse({
              ...ids,
              method: "agentToolResult",
              callId: frame.callId,
              text: boundedResult(redactSecrets(result.text, secrets)),
              isError: result.isError,
            }),
            stream.signal,
          );
        } catch (error) {
          if (signal?.aborted || stoppedFromOutside) return "done";
          // The result may or may not have arrived and is not sent twice: the turn is lost.
          if (isDisconnect(error) || isTimeout(error) || error instanceof UserDeviceOfflineError) {
            stopAtEnd = false;
            throw new Error(AGENT_INTERRUPTED_ERROR);
          }
          throw error;
        }
        if (result.pause) {
          // The person must answer in Dozo: this attempt ends, and the agent's next turn follows.
          stopAtEnd = false;
          return "paused";
        }
      }
    }
  } finally {
    signal?.removeEventListener("abort", abort);
    active.delete(request.runId);
    stream.abort();
    if (stopAtEnd && !stoppedFromOutside) await bestEffort("stop an agent on a computer", stop());
  }
}

/** Runs one of the bot's tools in the run's own executor, as the local agent's bridge does. */
async function runTool(
  request: AgentRunRequest,
  frame: Extract<AgentTurnFrame, { type: "toolCall" }>,
  signal: AbortSignal | undefined,
) {
  try {
    const result = await request.executeTool!(
      frame.name,
      frame.args,
      `${request.runId}:${frame.callId}`,
    );
    if (isPause(result)) return { text: AGENT_BRIDGE_PAUSED, isError: false, pause: true };
    return { text: toolResultText(result), isError: false, pause: false };
  } catch (error) {
    if (signal?.aborted) throw error;
    return {
      text: error instanceof Error ? error.message : "The tool failed.",
      isError: true,
      pause: false,
    };
  }
}

const isTimeout = (error: unknown) =>
  error instanceof DOMException && isTimeoutError(error);

import { mkdir, rm } from "node:fs/promises";
import type {
  AgentRunRequest,
  AgentRuntime,
  AgentRuntimeEvent,
  ConnectorTool,
} from "@rakazo/adapter-kit";
import type { AgentBridge, BridgeCall } from "./dozo-agent-bridge.js";
import { startAgentBridge } from "./dozo-agent-bridge.js";
import {
  dataFolder,
  enabledAgentProviders,
  markRun,
  runMarked,
  unmarkRun,
} from "./dozo-agent-data.js";
import { agentInput, decisionFrom, isPause, toolResultText } from "./dozo-agent-results.js";
import type { AgentDriver, AgentSession, AgentSessionEvent } from "./dozo-agent-types.js";
import {
  AGENT_BRIDGE_PAUSED,
  AGENT_INTERRUPTED_ERROR,
  AGENT_RECONNECT_ERROR,
  ALLOW_ONCE,
  CUSTOM_AGENT_PREFIX,
  DECLINE,
} from "./dozo-agent-types.js";
import { localCliHost, parseCliAccountRef } from "./dozo-cli-driver.js";

export { agentDataFolder, enabledAgentProviders } from "./dozo-agent-data.js";
export { agentInput, isPause, toolResultText } from "./dozo-agent-results.js";
export type {
  AgentDecision,
  AgentDriver,
  AgentSession,
  AgentSessionEvent,
  AgentStart,
} from "./dozo-agent-types.js";
export {
  AGENT_BRIDGE_PAUSED,
  AGENT_INTERRUPTED_ERROR,
  AGENT_OWN_MODEL,
  AGENT_OWN_RUNS_ONLY,
  AGENT_RECONNECT_ERROR,
  AGENT_TOKEN_TEXT,
  ALLOW_ONCE,
  DECLINE,
} from "./dozo-agent-types.js";

/**
 * Agent mode: a provider's own agent CLI on the person's computer runs a bot's whole turn, as the
 * person, with what they can reach. Dozo shows and stops what the agent asks about or runs through
 * Dozo; its own tools reach the agent through a bridge that runs them in the run's tool executor.
 * Everything that differs between agents is a driver; shared code never names one.
 */

/** A run's live agent: what it waits for, and the bridge its tools use. */
interface LiveRun {
  session: AgentSession;
  bridge: AgentBridge;
  /** An empty folder of this run's own, removed with it. */
  cwd: string;
  events?: AsyncIterator<AgentSessionEvent>;
  /** The approval the turn waits on, or a tool approval that ended the turn. */
  waiting?: { kind: "agent"; id: string } | { kind: "tool" };
  idle?: NodeJS.Timeout;
}

/** A run left waiting for the person is ended after this long. */
export const AGENT_WAIT_LIMIT_MS = 30 * 60_000;

const live = new Map<string, LiveRun>();

/**
 * Ends a run's live agent: its process, its bridge and its folder. The mark that it ran goes only
 * when the run itself ended; a run stopped from outside keeps it, so it is never started again.
 */
async function endRun(runId: string, ended: boolean) {
  const run = live.get(runId)!;
  live.delete(runId);
  clearTimeout(run.idle);
  run.session.close();
  await run.bridge.close();
  await rm(run.cwd, { recursive: true, force: true });
  if (ended) await unmarkRun(runId);
}

function toolsFor(request: AgentRunRequest): ConnectorTool[] {
  return request.executeTool ? request.tools : [];
}

/**
 * The runtime of agent connections, in front of the model runtime: a run whose model is an agent
 * tool's goes to that agent, every other to `next`. One process per run, kept by the process that
 * started it while the run waits for the person; a later attempt anywhere else ends the run as
 * interrupted instead of starting the agent again.
 */
export interface AgentRuntimeOptions {
  /** Refuses a turn on a server that bills for models or serves more than one person. */
  accessCheck: () => Promise<string | undefined>;
  /**
   * Refuses a run the person did not start themselves: the agent reads what they can read, so a
   * message from a chat app, another bot or a webhook must never reach it.
   */
  runAllowed: (runId: string) => Promise<string | undefined>;
  waitLimitMs?: number;
  /** Whether the agent's mode was turned on in settings (dozo-agent-modes.ts); the file counts too. */
  enabled?: (provider: string) => Promise<boolean>;
  /** The driver of an agent a person added themselves, read fresh for each run. */
  customDriver?: (provider: string) => Promise<AgentDriver | undefined>;
}

export function withAgentRuntime(
  next: AgentRuntime,
  drivers: readonly AgentDriver[],
  options: AgentRuntimeOptions,
): AgentRuntime {
  return {
    describe: () => next.describe(),
    async abort(runId) {
      if (live.has(runId)) await endRun(runId, false);
      await next.abort(runId);
    },
    run(request, context) {
      const { provider } = request.model;
      const driver = drivers.find((entry) => entry.provider === provider);
      if (driver) return runAgent(driver, request, context?.signal, options);
      const { customDriver } = options;
      if (!customDriver || !provider.startsWith(CUSTOM_AGENT_PREFIX))
        return next.run(request, context);
      return (async function* () {
        const found = await customDriver(provider);
        if (!found) throw new Error(AGENT_RECONNECT_ERROR);
        yield* runAgent(found, request, context?.signal, options);
      })();
    },
  };
}

async function* runAgent(
  driver: AgentDriver,
  request: AgentRunRequest,
  signal: AbortSignal | undefined,
  options: AgentRuntimeOptions,
): AsyncGenerator<AgentRuntimeEvent> {
  const host = localCliHost();
  const on =
    enabledAgentProviders().has(driver.provider) || (await options.enabled?.(driver.provider));
  if (!host || !on) throw new Error(`${driver.name} agent mode is not turned on on this server.`);
  const refusal = (await options.accessCheck()) ?? (await options.runAllowed(request.runId));
  if (refusal) throw new Error(refusal);
  // Only a connection made in settings, after the person's agreement and the check, names this.
  if (parseCliAccountRef(request.model.apiKey)?.kind !== "home")
    throw new Error(AGENT_RECONNECT_ERROR);
  const { runId } = request;
  // Each attempt runs Dozo's tools with its own executor, approvals and limits.
  let paused = false;
  const callTool: BridgeCall = async (name, args, callId) => {
    const result = await request.executeTool!(name, args, `${runId}:${callId}`);
    if (!isPause(result)) return { text: toolResultText(result), isError: false };
    // Nothing more of this turn reaches the run: the pause ends its attempt.
    paused = true;
    void live.get(runId)?.session.interrupt();
    return { text: AGENT_BRIDGE_PAUSED, isError: false };
  };
  let run = live.get(runId);
  if (run) {
    clearTimeout(run.idle);
    run.bridge.serve(toolsFor(request), callTool);
  } else {
    if (await runMarked(runId)) {
      await unmarkRun(runId);
      throw new Error(AGENT_INTERRUPTED_ERROR);
    }
    // A new folder for each run: nothing one run leaves there instructs the next.
    const cwd = dataFolder("agent-work", runId.replace(/[^\w-]/g, "_"));
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    const bridge = await startAgentBridge();
    // The agent lists Dozo's tools as it starts.
    bridge.serve(toolsFor(request), callTool);
    try {
      const session = await driver.start({
        host,
        cwd,
        model: request.model.id,
        instructions: request.instructions,
        bridge: bridge.launch,
      });
      run = { session, bridge, cwd };
    } catch (error) {
      await bridge.close();
      await rm(cwd, { recursive: true, force: true });
      throw error;
    }
    live.set(runId, run);
    await markRun(runId);
  }
  const current = run;
  const onAbort = () => current.session.close();
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  let failure: string | undefined;
  try {
    if (current.waiting?.kind === "agent") {
      await current.session.answer(current.waiting.id, decisionFrom(request));
    } else {
      const input = current.waiting?.kind === "tool" ? request.prompt : agentInput(request);
      current.events = current.session.turn(input)[Symbol.asyncIterator]();
    }
    current.waiting = undefined;
    for (;;) {
      const next = await current.events!.next();
      if (signal?.aborted) {
        await endRun(runId, false);
        return;
      }
      if (next.done) break;
      const event = next.value;
      if (paused) continue;
      if (event.type === "text") yield { type: "text", text: event.text };
      else if (event.type === "activity") yield { type: "progress", text: event.text };
      else if (event.type === "failed") failure = event.message;
      else if (event.type === "approval") {
        current.waiting = { kind: "agent", id: event.id };
        keepWaiting(runId, current, options.waitLimitMs);
        yield {
          type: "ask",
          text: event.summary,
          ...(event.detail ? { detail: event.detail } : {}),
          actions: [
            { id: "allow-once", label: ALLOW_ONCE },
            { id: "decline", label: DECLINE },
          ],
        };
        return;
      }
    }
    if (paused) {
      // A Dozo tool waits for approval: the agent's next turn follows the answer.
      current.waiting = { kind: "tool" };
      keepWaiting(runId, current, options.waitLimitMs);
      return;
    }
    await endRun(runId, true);
    if (failure) throw new Error(failure);
    yield { type: "done" };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    // A later call of an earlier attempt's executor would act for a run that moved on.
    current.bridge.serve([], undefined);
  }
}

function keepWaiting(runId: string, run: LiveRun, waitLimitMs = AGENT_WAIT_LIMIT_MS) {
  run.idle = setTimeout(() => void endRun(runId, true), waitLimitMs);
  run.idle.unref?.();
}

/** The runs whose agent process is live in this process, for tests. */
export function liveAgentRuns(): ReadonlyMap<string, unknown> {
  return live;
}

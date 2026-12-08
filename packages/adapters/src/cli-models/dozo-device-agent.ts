import type {
  AgentRunModel,
  AgentRunRequest,
  AgentRuntime,
  AgentRuntimeEvent,
} from "@rakazo/adapter-kit";
import { bestEffort } from "@rakazo/logging";
import { agentStopRequest } from "../dozo-agent-device-protocol.js";
import {
  AGENT_INTERRUPTED_ERROR,
  AGENT_RECONNECT_ERROR,
  enabledAgentProviders,
} from "./dozo-agent.js";
import { parseCliAccountRef } from "./dozo-cli-driver.js";
import type { DeviceAgentRunDeps } from "./dozo-device-agent-access.js";
import {
  DEVICE_OFFLINE_ERROR,
  deviceAgentAccessCheck,
  driverFor,
  isAgentProvider,
} from "./dozo-device-agent-access.js";
import { active, turnOnDevice } from "./dozo-device-agent-turn.js";
import { pausedBefore, STOP_WAIT_MS, sendShort } from "./dozo-device-agent-wire.js";

export type { DeviceAgentGateway } from "./dozo-device-agent-access.js";
export {
  DEVICE_OFFLINE_ERROR,
  deviceAgentAccessCheck,
  deviceAgentConnection,
  readDeviceAgentRows,
} from "./dozo-device-agent-access.js";
export { DEVICE_APPROVAL_EXPIRED_TEXT } from "./dozo-device-agent-turn.js";

/**
 * Agent mode on the person's own computer, for a bot on a hosted server: the desktop app there
 * runs the agent and its sign-in (`dozo-agent-device-protocol.ts`); this server runs the bot's
 * tools, approvals and the conversation, and sends the app only what a turn needs. Nothing here
 * queues, waits for a slot or polls: the turn starts in the process that holds the run.
 */

/**
 * The runtime of agent connections that name one of the person's computers, in front of `next`: a
 * run whose model is an agent goes to that computer, every other to `next`. A computer that is
 * offline before the turn starts is answered by the first backup model the bot or the person chose
 * that is not an agent, when there is one; once the agent said it started, a lost computer ends
 * the run as interrupted and never falls back.
 */
export function withDeviceAgentRuntime(next: AgentRuntime, deps: DeviceAgentRunDeps): AgentRuntime {
  return {
    describe: () => next.describe(),
    async abort(runId) {
      await bestEffort("stop an agent on a computer", active.get(runId)?.());
      await next.abort(runId);
    },
    run(request, context) {
      if (!isAgentProvider(request.model.provider)) return next.run(request, context);
      return runOnDevice(next, deps, request, context);
    },
  };
}

/** The first backup that is not an agent, with the ones after it. */
function backupsAfterAgent(request: AgentRunRequest) {
  const list = request.fallbackModels ?? [];
  const index = list.findIndex((choice) => !isAgentProvider(choice.provider));
  return index < 0
    ? undefined
    : {
        first: list[index]!,
        rest: list.slice(index + 1).filter((choice) => !isAgentProvider(choice.provider)),
      };
}

async function* runOnDevice(
  next: AgentRuntime,
  deps: DeviceAgentRunDeps,
  request: AgentRunRequest,
  context: Parameters<AgentRuntime["run"]>[1],
): AsyncGenerator<AgentRuntimeEvent> {
  // The server's own switch (the file in its data folder, as for an agent on its own computer):
  // off, nothing opens.
  if (!enabledAgentProviders().has(request.model.provider))
    throw new Error(
      `${driverFor(request.model.provider).name} agent mode is not turned on on this server.`,
    );
  const account = parseCliAccountRef(request.model.apiKey);
  if (account?.kind !== "device" || !deps.userDevices) throw new Error(AGENT_RECONNECT_ERROR);
  const access = await deviceAgentAccessCheck(deps)({
    runId: request.runId,
    provider: request.model.provider,
    deviceId: account.deviceId,
    connectionId: request.model.connectionId,
  });
  if (!access.ok && !access.offline) throw new Error(access.refusal);
  const resumed = pausedBefore(request);
  if (!access.ok) {
    if (!resumed) {
      yield* answerOnBackup(next, request, context);
      return;
    }
    // The agent already started in this run: a backup must not take over. If the computer comes
    // back its session is stopped, so none is left behind.
    await bestEffort(
      "stop an agent on a computer",
      sendShort(
        deps.userDevices,
        access.userId,
        account.deviceId,
        agentStopRequest.parse({ runId: request.runId, botId: request.botId, method: "agentStop" }),
        AbortSignal.timeout(STOP_WAIT_MS),
      ),
    );
    throw new Error(AGENT_INTERRUPTED_ERROR);
  }
  const outcome = yield* turnOnDevice(
    deps.userDevices,
    access.userId,
    account.deviceId,
    resumed,
    access.askInChat,
    request,
    context?.signal,
  );
  // The computer went away before the agent said it started: a backup may answer instead.
  if (outcome === "offline") yield* answerOnBackup(next, request, context);
}

/** The first backup that is not an agent answers; with none, the computer's being offline is the error. */
async function* answerOnBackup(
  next: AgentRuntime,
  request: AgentRunRequest,
  context: Parameters<AgentRuntime["run"]>[1],
): AsyncGenerator<AgentRuntimeEvent> {
  const backup = backupsAfterAgent(request);
  if (!backup) throw new Error(DEVICE_OFFLINE_ERROR);
  const { first, rest } = backup;
  const model: AgentRunModel = request.resolveFallbackModel
    ? await request.resolveFallbackModel(first.provider, first.id, first.connectionId)
    : { ...first };
  // The run is answered by this model from now on, and a reply says so (dozo-backup-replies.ts).
  await request.onModelChange?.(model.provider, model.id);
  yield* next.run({ ...request, model, fallbackModels: rest }, context);
}

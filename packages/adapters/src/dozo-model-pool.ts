import type { AssistantMessage, AssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AgentRunRequest } from "@rakazo/adapter-kit";
import type { ModelRoleChoice } from "@rakazo/contracts";
import { bestEffort } from "@rakazo/logging";
import { holdRequest, noteAccountOut, noteCallEnd } from "./dozo-account-outs.js";
import type { PoolDeps, RunModelPool } from "./dozo-model-pool-load.js";
import { connectionOutReason, outResetAt } from "./dozo-model-pool-reasons.js";
import { recordRest } from "./dozo-model-rests.js";
import { relayModelStream } from "./dozo-usage-limit.js";
import type { ExecutorDeps } from "./runs/executor/executor-deps.js";

export type { PoolDeps, RunModelPool } from "./dozo-model-pool-load.js";
export { livePoolConnections, loadRunModelPool } from "./dozo-model-pool-load.js";
export { connectionOutReason, poolResetAt } from "./dozo-model-pool-reasons.js";

/**
 * The run's backups with the pool's other open connections first, on the same model. Only when
 * the run started on the pool's connection: a run that started on a backup keeps the backups.
 */
export function withPoolMembers(
  pool: RunModelPool | undefined,
  running: { provider: string; modelId: string; connectionId?: string },
  thinkingLevel: ModelRoleChoice["thinkingLevel"],
  backups: ModelRoleChoice[],
): ModelRoleChoice[] {
  if (
    !pool?.members.length ||
    running.provider !== pool.provider ||
    running.modelId !== pool.modelId ||
    running.connectionId !== pool.credential.id
  )
    return backups;
  const members = new Set(pool.members);
  const repeated = (backup: ModelRoleChoice) =>
    backup.provider === pool.provider &&
    backup.modelId === pool.modelId &&
    backup.credentialId !== undefined &&
    members.has(backup.credentialId);
  return [
    ...pool.members.map((credentialId) => ({
      provider: pool.provider,
      modelId: pool.modelId,
      credentialId,
      thinkingLevel,
    })),
    ...backups.filter((backup) => !repeated(backup)),
  ];
}

const runPools = new WeakMap<AgentRunRequest, RunModelPool>();
/** The run's owner, whose connections rest when one runs out outside a pool (dozo-model-rests.ts). */
const runOwners = new WeakMap<
  AgentRunRequest,
  { prisma: PoolDeps["prisma"]; userId: string; events?: ExecutorDeps["events"] }
>();
/** Fallback streams whose current move to a backup follows a connection that ran out. */
const movingOut = new WeakSet<object>();
/** Per fallback stream, the first place in its backup chain where a pool connection was passed over. */
const passedOver = new WeakMap<object, number>();

/** The part of the runtime's fallback stream state the pool reads and moves. */
type FallbackState = { request: AgentRunRequest; nextIndex: number };

/** Hands the run's pool, and whose connections rest, to the model runtime with its request. */
export function withRunModelPool(
  request: AgentRunRequest,
  pool: RunModelPool | undefined,
  owner?: {
    deps: { prisma: PoolDeps["prisma"]; events?: ExecutorDeps["events"] };
    run: { userId: string };
  },
): AgentRunRequest {
  if (pool) runPools.set(request, pool);
  if (owner) {
    holdRequest(owner, request);
    runOwners.set(request, {
      prisma: owner.deps.prisma,
      userId: owner.run.userId,
      events: owner.deps.events,
    });
  }
  return request;
}

/**
 * Moves a failed call to the next backup. When the connection ran out, it rests first and the
 * pool's other connections may take the call, those passed over after an earlier failure of this
 * run included; after any other failure they are passed over.
 */
export async function switchAfterFailure(
  state: FallbackState,
  failed: { id: string; connectionId?: string },
  error: AssistantMessage,
  switchToNext: () => Promise<boolean>,
): Promise<boolean> {
  const pool = runPools.get(state.request);
  const reason = connectionOutReason(error);
  const owner = runOwners.get(state.request);
  // Every failure that moves the call on, so a run that ends on a usage limit is told from one
  // that ends on anything else (dozo-account-wait.ts).
  noteAccountOut(
    state.request,
    (failed.connectionId && reason) || "other",
    reason === "exhausted" ? outResetAt(error) : undefined,
  );
  const pooled =
    pool &&
    failed.connectionId &&
    (failed.connectionId === pool.credential.id || pool.members.includes(failed.connectionId));
  // A connection outside the run's pool rests on its own, so later runs start past it. The
  // switch does not wait for the record (it never fails); the person's apps hear of it after.
  if (reason && owner && failed.connectionId && !pooled)
    void recordRest(
      owner.prisma,
      owner.userId,
      { connectionId: failed.connectionId, modelId: failed.id },
      reason,
      outResetAt(error),
    ).then(() => owner.events?.publishRosterChange?.({ userIds: [owner.userId] }));
  if (!pool || !reason) return switchToNext();
  if (failed.connectionId)
    await bestEffort(
      "model pool cooldown",
      pool.recordOut(failed.connectionId, failed.id, reason, outResetAt(error)),
    );
  // Everything before that place was tried or ruled out, so the chain can go back to it.
  const from = passedOver.get(state);
  if (from !== undefined) state.nextIndex = Math.min(state.nextIndex, from);
  passedOver.delete(state);
  movingOut.add(state);
  try {
    return await switchToNext();
  } finally {
    movingOut.delete(state);
  }
}

/**
 * Whether the backup just taken from the chain (at `state.nextIndex - 1`) is one of the pool's
 * connections the current failure may not move to. It is kept for a later failure that ran out.
 */
export function skipsPoolMember(state: FallbackState, choice: { connectionId?: string }): boolean {
  const pool = runPools.get(state.request);
  if (!pool || !choice.connectionId || movingOut.has(state)) return false;
  if (!pool.members.includes(choice.connectionId)) return false;
  const index = state.nextIndex - 1;
  passedOver.set(state, Math.min(passedOver.get(state) ?? index, index));
  return true;
}

/**
 * The run's model stream as the turn reads it, noting how each call ended (dozo-account-outs.ts):
 * the failure a turn ends on is the last one noted, whether or not it moved the call on.
 */
export function notingCallEnds(
  request: AgentRunRequest,
  stream: AssistantMessageEventStream,
): AssistantMessageEventStream {
  return relayModelStream(stream, (event) => {
    if (event.type === "done") noteCallEnd(request, "answered");
    else if (event.type === "error") {
      const reason = connectionOutReason(event.error) ?? "other";
      noteCallEnd(request, reason, reason === "exhausted" ? outResetAt(event.error) : undefined);
    }
  });
}

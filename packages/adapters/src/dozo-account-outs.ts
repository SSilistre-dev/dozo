import type { AgentRunRequest } from "@rakazo/adapter-kit";
import type { PoolCooldownReason } from "@rakazo/core";

/**
 * How a run's model calls failed, in order: one of the person's own accounts ran out of its usage
 * (with when the provider said it opens again) or had its key refused, or anything else. Read when
 * the run would fail, to wait for an account instead (dozo-account-wait.ts). Held only in memory,
 * with the run's request, for as long as the run's attempt lasts.
 */
export type AccountOut = { reason: PoolCooldownReason | "other"; resetsAt?: number };

const outs = new WeakMap<AgentRunRequest, AccountOut[]>();
/** How the turn's latest model call ended: answered, or failed as an `AccountOut` says. */
const ends = new WeakMap<AgentRunRequest, AccountOut | { reason: "answered" }>();
/** The request of each run's hold (the attempt this process holds), set when its turn starts. */
const requests = new WeakMap<object, AgentRunRequest>();

export function holdRequest(hold: object, request: AgentRunRequest): void {
  requests.set(hold, request);
}

export function noteAccountOut(
  request: AgentRunRequest,
  reason: AccountOut["reason"],
  resetsAt?: number,
): void {
  outs.set(request, [...(outs.get(request) ?? []), { reason, ...(resetsAt ? { resetsAt } : {}) }]);
}

/**
 * How a model call of the run ended, as the turn sees it: whatever the fallback did before, the
 * last one noted is the one the turn ended on.
 */
export function noteCallEnd(
  request: AgentRunRequest,
  reason: AccountOut["reason"] | "answered",
  resetsAt?: number,
): void {
  ends.set(
    request,
    reason === "answered" ? { reason } : { reason, ...(resetsAt ? { resetsAt } : {}) },
  );
}

/** How the hold's turn's last model call ended; nothing when it made none. */
export function callEndOf(hold: object): AccountOut | { reason: "answered" } | undefined {
  const request = requests.get(hold);
  return request && ends.get(request);
}

/** Every failure of the hold's turn, oldest first. */
export function accountOutsOf(hold: object): AccountOut[] {
  const request = requests.get(hold);
  return (request && outs.get(request)) ?? [];
}

import type { AgentRunRequest } from "@rakazo/adapter-kit";
import type { PoolCooldownReason } from "@rakazo/core";

/**
 * What a run's model calls learned of the person's own accounts: each time one ran out of its
 * usage or had its key refused, and when the provider said it opens again. Read when the run
 * would fail, to wait for an account instead (dozo-account-wait.ts). Held only in memory, with the
 * run's request, for as long as the run's attempt lasts.
 */
export type AccountOut = { reason: PoolCooldownReason; resetsAt?: number };

const outs = new WeakMap<AgentRunRequest, AccountOut[]>();
/** The request of each run's hold (the attempt this process holds), set when its turn starts. */
const requests = new WeakMap<object, AgentRunRequest>();

export function holdRequest(hold: object, request: AgentRunRequest): void {
  requests.set(hold, request);
}

export function noteAccountOut(
  request: AgentRunRequest,
  reason: PoolCooldownReason,
  resetsAt?: number,
): void {
  outs.set(request, [...(outs.get(request) ?? []), { reason, ...(resetsAt ? { resetsAt } : {}) }]);
}

/** Every account that ran out during the hold's turn, oldest first. */
export function accountOutsOf(hold: object): AccountOut[] {
  const request = requests.get(hold);
  return (request && outs.get(request)) ?? [];
}

import { CONNECT_CREDENTIAL_PROXY } from "./credential-proxy/credential-proxy.tool-definition.js";
import type { RunContext, RunState } from "./runs/assembly/run-context.js";
import { isRunTainted } from "./runs/assembly/run-context.js";

/** The sign-up each call was let through to wait on, by the attempt's state and the call. */
const waits = new WeakMap<RunState, Map<string, unknown>>();

/**
 * Whether a call that starts a sign-up at the credential proxy waits for the owner. Whoever
 * approves a sign-up picks where this bot's shell calls go, so starting one that outside text may
 * have asked for is the owner's to allow each time. Waiting on a started one asks nothing.
 * Upstream dropped this.
 */
export async function credentialProxySignUpHeld(
  ctx: RunContext,
  call: { name: string; executionId: string },
): Promise<boolean> {
  if (call.name !== CONNECT_CREDENTIAL_PROXY) return false;
  const signUp = ctx.state.credentialProxy?.signUp;
  if (!signUp) return isRunTainted(ctx);
  const known = waits.get(ctx.state) ?? new Map<string, unknown>();
  waits.set(ctx.state, known.set(call.executionId, signUp));
  return false;
}

/**
 * The answer for a call let through to wait whose sign-up another call finished first: it starts
 * no other one, which would skip the hold. Read in the call's turn, once the calls before it ended.
 */
export function credentialProxyWaitEnded(
  ctx: RunContext,
  executionId: string,
): { error: string } | undefined {
  const awaited = waits.get(ctx.state)?.get(executionId);
  waits.get(ctx.state)?.delete(executionId);
  if (!awaited || ctx.state.credentialProxy?.signUp === awaited) return undefined;
  return {
    error:
      "The sign-up this call waited for has already ended. Call it again only if the user still wants to connect.",
  };
}

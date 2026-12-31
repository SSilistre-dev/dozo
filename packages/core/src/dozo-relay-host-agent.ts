import {
  RELAY_AGENT_PROOF_HEADER,
  RELAY_CHANNEL_HEADER,
  RELAY_SESSION_REVOKE_PATH,
  relayAgentProofMessage,
} from "@rakazo/contracts";
import { cancelResponseBody } from "./primitives/http-response.js";

// How the computer's agent proves itself to the local server and what a phone's request loses on
// the way (dozo-relay-host.ts).

/** A phone's request as it reaches the local server: never with the agent's headers it sent. */
export function phoneRequest(request: Request) {
  const headers = new Headers(request.headers);
  headers.delete(RELAY_AGENT_PROOF_HEADER);
  headers.delete(RELAY_CHANNEL_HEADER);
  return new Request(request, { headers, duplex: "half" } as RequestInit);
}

/**
 * The agent's proof for one request: the time and an HMAC of the request kind, the channel and
 * the time under the key it shares with the local server. The key itself never travels.
 */
export async function relayAgentProof(
  sessionKey: string,
  request: { method: string; path: string; channel: string },
  now: number,
) {
  const subtle = globalThis.crypto.subtle;
  const key = await subtle.importKey(
    "raw",
    new TextEncoder().encode(sessionKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const message = new TextEncoder().encode(relayAgentProofMessage({ ...request, time: now }));
  const mac = new Uint8Array(await subtle.sign("HMAC", key, message));
  return `${now}.${[...mac].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** The agent's own request to the local server about `channel`. */
export async function agentRequest(
  request: Request,
  channel: string,
  sessionKey: string,
  now: number,
) {
  const headers = new Headers(request.headers);
  const path = new URL(request.url).pathname;
  headers.set(RELAY_CHANNEL_HEADER, channel);
  headers.set(
    RELAY_AGENT_PROOF_HEADER,
    await relayAgentProof(sessionKey, { method: request.method, path, channel }, now),
  );
  return new Request(request, { headers, duplex: "half" } as RequestInit);
}

/** Ends the phone sign-in the local server gave on `channel`; resolves whether it answered. */
export async function revokePhoneSession(deps: {
  origin: string;
  sessionKey: string;
  channel: string;
  fetch?: typeof fetch;
  now?: () => number;
}): Promise<boolean> {
  const request = await agentRequest(
    new Request(new URL(RELAY_SESSION_REVOKE_PATH, deps.origin), { method: "POST" }),
    deps.channel,
    deps.sessionKey,
    (deps.now ?? Date.now)(),
  );
  try {
    const response = await (deps.fetch ?? fetch)(request);
    cancelResponseBody(response);
    return response.ok;
  } catch (error) {
    if (error instanceof TypeError) return false;
    throw error;
  }
}

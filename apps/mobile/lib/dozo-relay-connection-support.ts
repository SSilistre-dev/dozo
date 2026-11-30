// What the relay connection shares with its callers: the pairing record, its errors, the address
// a paired computer answers on, the pairing offer and the request a computer is sent.
import type { RelayAppPairing, RelayPairingOffer } from "@rakazo/contracts";
import type { RelayConnect, RelayCrypto, RelayWebTypes } from "@rakazo/core";
import { parseRelayPairingOffer } from "@rakazo/core";

/** What the phone keeps after pairing (`RelayAppPairingSchema`). */
export type RelayPairing = RelayAppPairing;

export type RelayPairingStore = {
  load(): Promise<RelayPairing | null>;
  save(pairing: RelayPairing): Promise<void>;
  clear(): Promise<void>;
};

export type RelayDeps = {
  crypto: RelayCrypto;
  /** Opens a socket with the token in the upgrade; rejects with `RelayHttpError` when refused. */
  connect: RelayConnect;
  web: RelayWebTypes;
  now?: () => number;
  /** How long a request waits for the computer before it fails like an unreachable server. */
  sessionWaitMs?: number;
};

/** The failure every caller already handles for a server that does not answer. */
export class RelayUnreachableError extends TypeError {
  override name = "RelayUnreachableError";
  constructor(readonly reason: string) {
    super("Network request failed");
  }
}

/** Why pairing did not complete, in terms the pairing screen words for the user. */
export class RelayPairingError extends Error {
  override name = "RelayPairingError";
  constructor(
    readonly kind: "invalid" | "expired" | "used" | "unreachable" | "not-dozo",
    options?: { cause?: unknown },
  ) {
    super(`pairing failed: ${kind}`, options);
  }
}

export const RELAY_HOST_SUFFIX = ".computer.dozo.invalid";

/**
 * The server address the app uses for a paired computer. Its name is random, not the channel id:
 * whatever the system still loads by this address on its own (an image, say) asks DNS for a name
 * that says nothing about the channel.
 */
export function relayOrigin(originId: string) {
  return `https://${originId}${RELAY_HOST_SUFFIX}`;
}

export function isRelayOrigin(origin: string) {
  return /^https:\/\/[0-9a-f]{32}\.computer\.dozo\.invalid$/.test(origin);
}

/** The offer in a pasted text: the offer itself or a link carrying it after `#`. */
export function offerText(input: string) {
  const trimmed = input.trim();
  const hash = trimmed.indexOf("#");
  return hash >= 0 ? trimmed.slice(hash + 1) : trimmed;
}

/** The offer in a scanned link or pasted text, checked before the user is asked anything. */
export function readPairingOffer(input: string, now: number): RelayPairingOffer {
  try {
    return parseRelayPairingOffer(offerText(input), now);
  } catch (error) {
    throw new RelayPairingError(
      error instanceof Error && error.message.includes("expired") ? "expired" : "invalid",
    );
  }
}

/** The one body a request may carry here: what `init` gives, else a `Request`'s readable stream. */
export function requestOptions(input: RequestInfo | URL, init: RequestInit = {}) {
  if (typeof input !== "object" || !("method" in input))
    return { url: String(input), options: init };
  const request = input as Request & { _bodyInit?: unknown };
  // React Native's Request keeps its body where only its own fetch reads it: say so, never drop it.
  if (init.body === undefined && !request.body && request._bodyInit != null) {
    throw new TypeError("pass the body in the second argument when the request goes to a computer");
  }
  const options: RequestInit = {
    method: request.method,
    headers: request.headers,
    body: request.body ?? undefined,
    signal: request.signal,
    redirect: request.redirect,
    ...init,
  };
  return { url: request.url, options };
}

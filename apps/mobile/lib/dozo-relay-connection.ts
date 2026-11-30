import type { RelayPairingOffer } from "@rakazo/contracts";
import { decodeRelayBytes, relayPairingSecrets } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { RelayConnection } from "./dozo-relay-connection-socket";
import type { RelayDeps, RelayPairing } from "./dozo-relay-connection-support";
import { RelayPairingError } from "./dozo-relay-connection-support";

/**
 * The phone's end of the relay: pairs with the computer from its offer and carries the app's
 * requests to it. The paired computer is a server like any other to the rest of the app: its own
 * `https` origin, which no network can resolve (`.invalid`), so only this module answers it.
 * Protocol: `dozo/relay/PROTOCOL.md`.
 */

export type { RelayConnection } from "./dozo-relay-connection-socket";
export type {
  RelayDeps,
  RelayPairing,
  RelayPairingStore,
} from "./dozo-relay-connection-support";
export {
  isRelayOrigin,
  offerText,
  RELAY_HOST_SUFFIX,
  RelayPairingError,
  RelayUnreachableError,
  readPairingOffer,
  relayOrigin,
} from "./dozo-relay-connection-support";

const hex = (bytes: Uint8Array) =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** A connection for a stored pairing. */
export function pairedConnection(deps: RelayDeps, pairing: RelayPairing) {
  return new RelayConnection(deps, { kind: "paired", pairing });
}

/**
 * Pairs with the computer whose offer the user scanned or pasted and agreed to: one session with
 * the offer's secret, then a first request, which completes the pairing on the computer and proves
 * a Dozo server answers. Resolves with the live connection and the record to store.
 */
export async function pairRelay(
  offer: RelayPairingOffer,
  deps: RelayDeps,
): Promise<{ connection: RelayConnection; pairing: RelayPairing }> {
  const { psk, token } = await relayPairingSecrets(deps.crypto, decodeRelayBytes(offer.secret));
  const connection = new RelayConnection(deps, {
    kind: "pairing",
    originId: hex(deps.crypto.randomBytes(16)),
    relay: offer.relay.replace(/\/+$/, ""),
    channel: offer.channel,
    hostKey: offer.hostKey,
    appKey: await deps.crypto.generateKeyPair(),
    psk,
    token,
    pairingKey: null,
  });
  try {
    const response = await connection.fetch(`${connection.origin}/rpc/health`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "rakazo://" },
      body: JSON.stringify({ json: {} }),
    });
    const body = (await bestEffort("read the health answer", response.json())) as
      | { json?: { ok?: unknown } }
      | undefined;
    if (!response.ok || body?.json?.ok !== true) throw new RelayPairingError("not-dozo");
  } catch (error) {
    connection.close();
    if (error instanceof RelayPairingError) throw error;
    throw new RelayPairingError("unreachable", { cause: error });
  }
  const pairing = connection.pairing();
  /* v8 ignore next: a request answered over a session, so the session gave its key. */
  if (!pairing) throw new RelayPairingError("unreachable");
  connection.confirmPaired(pairing);
  return { connection, pairing };
}

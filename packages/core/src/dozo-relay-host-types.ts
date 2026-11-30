import type { RelayCrypto, RelayKeyPair } from "./dozo-relay-channel.js";
import type { RelayWebSocket } from "./dozo-relay-ws.js";

// The shapes, errors and limits the computer's relay end shares (dozo-relay-host.ts).

/** One channel as the host stores it. Keys and tokens are base64url. */
export type RelayHostChannel = {
  channel: string;
  relay: string;
  hostToken: string;
  createdAt: number;
  /** While the offer is open: the first session's key and when the offer ends. */
  pairing: { psk: string; expiresAt: number } | null;
  /** After pairing: the phone's public key and the key of every later session. */
  app: {
    key: string;
    pairingKey: string;
    verifierSet: boolean;
    pairedAt: number;
    /** When the user approved the phone on the computer; until then it gets no sign-in. */
    approvedAt?: number | null;
  } | null;
};

/** Where the host keeps its key pair and channels; a file today, the OS key store later. */
export type RelayHostStore = {
  /** The host's long-term key pair, made with `create` the first time. */
  hostKey(create: () => Promise<RelayKeyPair>): Promise<RelayKeyPair>;
  /** Every channel, with an approval given through `approve` as `app.approvedAt`. */
  list(): Promise<RelayHostChannel[]>;
  put(channel: RelayHostChannel): Promise<void>;
  /**
   * Records the user's approval of the phone on `channel` apart from the channel itself: the
   * running agent rewrites the channel (pairing, its verifier), and a copy it read before the
   * approval must not undo it.
   */
  approve(channel: string, approvedAt: number): Promise<void>;
  remove(channel: string): Promise<void>;
  /** Calls back when the store may have changed under this process; returns the stop function. */
  watch?(onChange: () => void): () => void;
};

/** Opens a socket to the relay with the token, or rejects (with `RelayHttpError` when refused). */
export type RelayConnect = (
  url: string,
  token: string,
  signal: AbortSignal,
) => Promise<RelayWebSocket>;

export type RelayHostEvent =
  | { event: "connected"; channel: string }
  | { event: "peer"; channel: string; present: boolean }
  | { event: "paired"; channel: string; appKey: string }
  | { event: "approval"; channel: string; code: string; platform: string | null }
  | { event: "approved"; channel: string }
  | { event: "disconnected"; channel: string; reason: string; retryInMs: number }
  | { event: "refused"; channel: string; reason: string }
  | { event: "revoked"; channel: string }
  | { event: "expired"; channel: string }
  | { event: "error"; channel?: string; reason: string };

export class RelayHostError extends Error {
  override name = "RelayHostError";
}

/** The relay refused a request or an upgrade; `retryAfterMs` is the wait a 429 asked for. */
export class RelayHttpError extends Error {
  override name = "RelayHttpError";
  constructor(
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(`relay answered ${status}`);
  }
}

export type HostDeps = {
  store: RelayHostStore;
  crypto: RelayCrypto;
  fetch?: typeof fetch;
  now?: () => number;
};

export const HTTP_ATTEMPTS = 4;

/** How long a paired phone waits for the user's approval before the pairing is dropped. */
export const RELAY_APPROVAL_MS = 5 * 60_000;

export type RelayHostOptions = HostDeps & {
  connect: RelayConnect;
  /** The loopback server requests go to, such as `http://127.0.0.1:3000`. */
  origin: string;
  forward?: (request: Request) => Promise<Response>;
  /**
   * The key the local server checks for a phone's sign-in (`DOZO_RELAY_AGENT_KEY`). Without it
   * phones get no sign-in from this computer.
   */
  sessionKey?: string;
  onEvent(event: RelayHostEvent): void;
  /** Stops everything; the promise resolves once the sockets are closed. */
  signal: AbortSignal;
  random?: () => number;
};

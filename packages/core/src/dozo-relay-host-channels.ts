import {
  RELAY_PAIRING_TTL_MS,
  RELAY_PROTOCOL_VERSION,
  RelayPairingOfferSchema,
  RelayRegisterResponseSchema,
} from "@rakazo/contracts";
import {
  encodeRelayBytes,
  encodeRelayPairingOffer,
  relayPairingSecrets,
  relayVerifier,
} from "./dozo-relay-channel.js";
import { revokePhoneSession } from "./dozo-relay-host-agent.js";
import { relayHttp } from "./dozo-relay-host-http.js";
import type { HostDeps, RelayHostStore } from "./dozo-relay-host-types.js";
import { HTTP_ATTEMPTS, RelayHostError, RelayHttpError } from "./dozo-relay-host-types.js";
import { retry } from "./primitives/retry.js";

// What a person does to a pairing from the computer: offer one, list them, approve a phone and
// remove one (dozo-relay-host.ts).

/**
 * Registers a channel and returns the offer text for the QR code. The offer works once, for ten
 * minutes, and only while `runRelayHost` is connected for this store.
 */
export async function pairRelayHost(deps: HostDeps & { relay: string }) {
  const { store, crypto } = deps;
  const relay = relayBase(deps.relay);
  const now = deps.now ?? Date.now;
  const hostKey = await store.hostKey(() => crypto.generateKeyPair());
  const secret = crypto.randomBytes(32);
  const { psk, token } = await relayPairingSecrets(crypto, secret);
  const hostToken = encodeRelayBytes(crypto.randomBytes(32));
  const expiresAt = now() + RELAY_PAIRING_TTL_MS;
  const body = {
    hostVerifier: await relayVerifier(crypto, hostToken),
    pairVerifier: await relayVerifier(crypto, token),
    pairExpiresAt: expiresAt,
  };
  const answer = await retry(
    async () => {
      const response = await relayHttp(deps, relay, "POST", "/v1/channels", null, body);
      return response.json();
    },
    { attempts: HTTP_ATTEMPTS },
  );
  const parsed = RelayRegisterResponseSchema.safeParse(answer);
  if (!parsed.success) throw new RelayHostError("relay answered with an unexpected body");
  const { channel } = parsed.data;
  // Ids are file names on a case-insensitive disk; a relay must not replace a pairing by reusing one.
  const held = await store.list();
  if (held.some((entry) => entry.channel.toLowerCase() === channel.toLowerCase())) {
    throw new RelayHostError("relay returned a channel that is already paired");
  }
  await store.put({
    channel,
    relay,
    hostToken,
    createdAt: now(),
    pairing: { psk: encodeRelayBytes(psk), expiresAt },
    app: null,
  });
  const offer = encodeRelayPairingOffer({
    v: RELAY_PROTOCOL_VERSION,
    relay,
    channel,
    hostKey: encodeRelayBytes(hostKey.publicKey),
    secret: encodeRelayBytes(secret),
    expiresAt,
  });
  return { channel, relay, expiresAt, offer };
}

/** What each channel is, without its keys or tokens. */
export async function listRelayChannels(store: RelayHostStore) {
  return (await store.list()).map((entry) =>
    entry.app
      ? {
          channel: entry.channel,
          relay: entry.relay,
          state: "paired" as const,
          appKey: entry.app.key,
          pairedAt: entry.app.pairedAt,
          approved: Boolean(entry.app.approvedAt),
        }
      : {
          channel: entry.channel,
          relay: entry.relay,
          state: "pairing" as const,
          expiresAt: entry.pairing?.expiresAt,
        },
  );
}

/** Records the user's approval of the phone on `channel`; a running agent picks it up. */
export async function approveRelayChannel(deps: {
  store: RelayHostStore;
  channel: string;
  now?: () => number;
}) {
  const entry = (await deps.store.list()).find((item) => item.channel === deps.channel);
  if (!entry) throw new RelayHostError("no such channel");
  if (!entry.app) throw new RelayHostError("no phone has paired on this channel yet");
  if (entry.app.approvedAt) return;
  await deps.store.approve(entry.channel, (deps.now ?? Date.now)());
}

/**
 * Removes a pairing: deletes the channel on the relay, which closes both sockets, and forgets its
 * keys. The keys go even when the relay cannot be reached: without them nothing answers the phone.
 * With the local server's origin and the agent's key, the phone's sign-in there ends too.
 */
export async function revokeRelayChannel(
  deps: HostDeps & {
    channel: string;
    attempts?: number;
    origin?: string;
    sessionKey?: string;
  },
): Promise<{ relay: "deleted" | "unreachable"; session: "revoked" | "unreachable" | "skipped" }> {
  const entry = (await deps.store.list()).find((item) => item.channel === deps.channel);
  if (!entry) throw new RelayHostError("no such channel");
  let relay: "deleted" | "unreachable" = "deleted";
  try {
    await retry(
      () =>
        relayHttp(
          deps,
          entry.relay,
          "DELETE",
          `/v1/channels/${entry.channel}`,
          entry.hostToken,
        ).then(() => undefined),
      { attempts: deps.attempts ?? HTTP_ATTEMPTS },
    );
  } catch (error) {
    if (!(error instanceof RelayHttpError && error.status === 404)) relay = "unreachable";
  }
  await deps.store.remove(entry.channel);
  // Said, not left out: a phone's sign-in that was not ended is the caller's to know about.
  if (!deps.origin || !deps.sessionKey) return { relay, session: "skipped" };
  const ended = await revokePhoneSession({
    origin: deps.origin,
    sessionKey: deps.sessionKey,
    channel: entry.channel,
    fetch: deps.fetch,
  });
  return { relay, session: ended ? "revoked" : "unreachable" };
}

/** The relay's base address without a trailing slash; https, or http on loopback. */
function relayBase(value: string) {
  const trimmed = value.replace(/\/+$/, "");
  // The schema's https check parses the address itself, and throws on one that is not a URL.
  if (!URL.canParse(trimmed) || !RelayPairingOfferSchema.shape.relay.safeParse(trimmed).success)
    throw new RelayHostError("relay address must be https");
  return trimmed;
}

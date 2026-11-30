import { RelayRecordType } from "@rakazo/contracts";
import { concat, KEY, LABEL, nonce, TAG, utf8 } from "./dozo-relay-channel-bytes.js";
import type { SessionOptions } from "./dozo-relay-channel-session.js";
import { Session } from "./dozo-relay-channel-session.js";
import type { RelayChannel, RelayCrypto, RelayKeyPair } from "./dozo-relay-channel-types.js";
import { RelayChannelError } from "./dozo-relay-channel-types.js";

/**
 * The sealed channel between a phone ("app") and the user's computer ("host") through a relay
 * that sees only ciphertext. Handshake, keys and record layout: `dozo/relay/PROTOCOL.md`.
 */

export { decodeRelayBytes, encodeRelayBytes } from "./dozo-relay-channel-bytes.js";
export { webRelayCrypto } from "./dozo-relay-channel-crypto.js";
export {
  encodeRelayPairingOffer,
  parseRelayPairingOffer,
  relayApprovalCode,
  relayAppToken,
  relayPairingLink,
  relayPairingSecrets,
  relayVerifier,
} from "./dozo-relay-channel-pairing.js";
export type {
  RelayAead,
  RelayChannel,
  RelayCrypto,
  RelayDuplex,
  RelayKeyPair,
  RelayReceiver,
} from "./dozo-relay-channel-types.js";
export { RelayChannelError } from "./dozo-relay-channel-types.js";

const HELLO_BYTES = 1 + KEY + KEY + TAG;
const WELCOME_BYTES = 1 + KEY + TAG;

/** The phone's end: sends `hello` at once and resolves when the host's `welcome` checks out. */
export function openAppChannel(
  options: SessionOptions & { appKey: RelayKeyPair; hostKey: Uint8Array },
): Promise<RelayChannel> {
  const session = new Session(options, "app");
  return session.start(async (first) => {
    const { crypto, appKey, hostKey, psk } = options;
    const ephemeral = await crypto.generateKeyPair();
    const th1 = await transcript(
      crypto,
      options.channel,
      hostKey,
      appKey.publicKey,
      ephemeral.publicKey,
    );
    const ikm1 = concat(await crypto.dh(ephemeral, hostKey), await crypto.dh(appKey, hostKey));
    const helloKey = await crypto.hkdf(ikm1, psk, concat(LABEL, utf8(" hello"), th1), KEY);
    const tag1 = await (await crypto.aead(helloKey)).seal(nonce(0), th1, new Uint8Array(0));
    session.sendRaw(concat([RelayRecordType.hello], appKey.publicKey, ephemeral.publicKey, tag1));

    const welcome = await first();
    if (welcome.length !== WELCOME_BYTES || welcome[0] !== RelayRecordType.welcome) {
      throw new RelayChannelError("expected a welcome");
    }
    const hostEphemeral = welcome.subarray(1, 1 + KEY);
    const ikm2 = concat(
      ikm1,
      await crypto.dh(ephemeral, hostEphemeral),
      await crypto.dh(appKey, hostEphemeral),
    );
    const keys = await sessionKeys(crypto, ikm2, psk, th1, hostEphemeral);
    await openTag(crypto, keys.welcome, keys.th2, welcome.subarray(1 + KEY));
    return { ...keys, peerKey: hostKey, sendKey: keys.appToHost, receiveKey: keys.hostToApp };
  });
}

/**
 * The computer's end: waits for `hello`. With `appKey` null it pairs and accepts any phone that
 * knows the offer's secret; otherwise only the paired phone.
 */
export function acceptHostChannel(
  options: SessionOptions & { hostKey: RelayKeyPair; appKey: Uint8Array | null },
): Promise<RelayChannel> {
  const session = new Session(options, "host");
  return session.start(async (first) => {
    const { crypto, hostKey, psk } = options;
    const hello = await first();
    if (hello.length !== HELLO_BYTES || hello[0] !== RelayRecordType.hello) {
      throw new RelayChannelError("expected a hello");
    }
    const appKey = hello.slice(1, 1 + KEY);
    const appEphemeral = hello.subarray(1 + KEY, 1 + 2 * KEY);
    if (options.appKey && !equalBytes(appKey, options.appKey)) {
      throw new RelayChannelError("not the paired app");
    }
    const th1 = await transcript(crypto, options.channel, hostKey.publicKey, appKey, appEphemeral);
    const ikm1 = concat(await crypto.dh(hostKey, appEphemeral), await crypto.dh(hostKey, appKey));
    const helloKey = await crypto.hkdf(ikm1, psk, concat(LABEL, utf8(" hello"), th1), KEY);
    await openTag(crypto, helloKey, th1, hello.subarray(1 + 2 * KEY));

    const ephemeral = await crypto.generateKeyPair();
    const ikm2 = concat(
      ikm1,
      await crypto.dh(ephemeral, appEphemeral),
      await crypto.dh(ephemeral, appKey),
    );
    const keys = await sessionKeys(crypto, ikm2, psk, th1, ephemeral.publicKey);
    const tag2 = await (await crypto.aead(keys.welcome)).seal(
      nonce(0),
      keys.th2,
      new Uint8Array(0),
    );
    session.sendRaw(concat([RelayRecordType.welcome], ephemeral.publicKey, tag2));
    return { ...keys, peerKey: appKey, sendKey: keys.hostToApp, receiveKey: keys.appToHost };
  });
}

async function transcript(
  crypto: RelayCrypto,
  channel: string,
  hostKey: Uint8Array,
  appKey: Uint8Array,
  appEphemeral: Uint8Array,
) {
  return crypto.sha256(concat(LABEL, utf8(channel), hostKey, appKey, appEphemeral));
}

async function sessionKeys(
  crypto: RelayCrypto,
  ikm: Uint8Array,
  psk: Uint8Array,
  th1: Uint8Array,
  hostEphemeral: Uint8Array,
) {
  const th2 = await crypto.sha256(concat(th1, hostEphemeral));
  const okm = await crypto.hkdf(ikm, psk, concat(LABEL, utf8(" session"), th2), 4 * KEY);
  return {
    th2,
    welcome: okm.slice(0, KEY),
    appToHost: okm.slice(KEY, 2 * KEY),
    hostToApp: okm.slice(2 * KEY, 3 * KEY),
    pairingKey: okm.slice(3 * KEY),
  };
}

async function openTag(crypto: RelayCrypto, key: Uint8Array, aad: Uint8Array, tag: Uint8Array) {
  try {
    await (await crypto.aead(key)).open(nonce(0), aad, tag);
  } catch {
    throw new RelayChannelError("handshake failed authentication");
  }
}

function equalBytes(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

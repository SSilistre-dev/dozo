import type { RelayPairingOffer } from "@rakazo/contracts";
import { RelayPairingOfferSchema } from "@rakazo/contracts";
import {
  concat,
  decodeRelayBytes,
  encodeRelayBytes,
  KEY,
  LABEL,
  utf8,
} from "./dozo-relay-channel-bytes.js";
import type { RelayCrypto } from "./dozo-relay-channel-types.js";
import { RelayChannelError } from "./dozo-relay-channel-types.js";

// The pairing offer and the secrets and codes derived from the pairing (see dozo-relay-channel.ts).

/** The pairing secret's two uses: the first session's `psk`, and the relay token while pairing. */
export async function relayPairingSecrets(crypto: RelayCrypto, secret: Uint8Array) {
  const psk = await crypto.hkdf(
    secret,
    new Uint8Array(0),
    concat(LABEL, utf8(" pairing psk")),
    KEY,
  );
  const token = await crypto.hkdf(
    secret,
    new Uint8Array(0),
    concat(LABEL, utf8(" pairing token")),
    KEY,
  );
  return { psk, token: encodeRelayBytes(token) };
}

/** The phone's relay token after pairing; the host derives the same one to register its verifier. */
export async function relayAppToken(crypto: RelayCrypto, pairingKey: Uint8Array) {
  return encodeRelayBytes(
    await crypto.hkdf(pairingKey, new Uint8Array(0), concat(LABEL, utf8(" app token")), KEY),
  );
}

/**
 * The six digits both ends show while the user approves the phone on the computer. From the
 * pairing key, which only the two ends hold, so a code that matches proves it is this phone.
 */
export async function relayApprovalCode(crypto: RelayCrypto, pairingKey: Uint8Array) {
  const bytes = await crypto.hkdf(
    pairingKey,
    new Uint8Array(0),
    concat(LABEL, utf8(" approval code")),
    4,
  );
  const value = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
  return String(value % 1_000_000).padStart(6, "0");
}

/** What the relay stores for a token: its SHA-256, base64url. */
export async function relayVerifier(crypto: RelayCrypto, token: string) {
  return encodeRelayBytes(await crypto.sha256(utf8(token)));
}

/** The text of a QR code or deep link parameter: base64url of the offer's JSON. */
export function encodeRelayPairingOffer(offer: RelayPairingOffer) {
  return encodeRelayBytes(utf8(JSON.stringify(RelayPairingOfferSchema.parse(offer))));
}

/**
 * What the QR code holds: a link the phone's camera opens in the app, on the fork's own scheme so an
 * upstream app on the same phone never claims it. The offer travels after `#`, which no browser or
 * server receives, so it never lands in a log or a referrer.
 */
export function relayPairingLink(offerText: string) {
  return `dozo://pair#${offerText}`;
}

/** Throws on a malformed or expired offer. */
export function parseRelayPairingOffer(text: string, now: number): RelayPairingOffer {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decodeRelayBytes(text)));
  } catch {
    throw new RelayChannelError("not a pairing offer");
  }
  const parsed = RelayPairingOfferSchema.safeParse(json);
  if (!parsed.success) throw new RelayChannelError("not a pairing offer");
  if (parsed.data.expiresAt <= now) throw new RelayChannelError("pairing offer expired");
  return parsed.data;
}

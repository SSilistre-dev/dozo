// The channel's shared types and its error (see dozo-relay-channel.ts).

export type RelayKeyPair = { publicKey: Uint8Array; privateKey: Uint8Array };

export type RelayAead = {
  seal(nonce: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array>;
  /** Rejects when the tag does not match. */
  open(nonce: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Promise<Uint8Array>;
};

/**
 * The primitives the channel needs: X25519, HKDF-SHA-256, SHA-256 and AES-256-GCM. The default
 * is WebCrypto; a runtime without it (React Native's engine) passes an implementation built on an
 * audited library with the same algorithms.
 */
export type RelayCrypto = {
  randomBytes(length: number): Uint8Array;
  generateKeyPair(): Promise<RelayKeyPair>;
  dh(own: RelayKeyPair, peerPublicKey: Uint8Array): Promise<Uint8Array>;
  hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array>;
  sha256(data: Uint8Array): Promise<Uint8Array>;
  aead(key: Uint8Array): Promise<RelayAead>;
};

/** Receives what a duplex delivers, in order, until it closes once. */
export type RelayReceiver = { receive(data: Uint8Array): void; closed(error: Error): void };

/** A message pipe: the relay socket below the channel, and the channel below the multiplexer. */
export type RelayDuplex = {
  send(data: Uint8Array): void;
  close(reason: string): void;
  /** Messages that arrived before a receiver was attached are delivered to it then. */
  attach(receiver: RelayReceiver): void;
};

export type RelayChannel = RelayDuplex & {
  /** The other end's long-term public key: the host learns the phone's from the pairing. */
  peerKey: Uint8Array;
  /** Both ends store it after pairing; it is the `psk` of every later session. */
  pairingKey: Uint8Array;
};

export class RelayChannelError extends Error {
  override name = "RelayChannelError";
}

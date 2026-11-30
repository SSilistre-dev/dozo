import { decodeRelayBytes, encodeRelayBytes } from "./dozo-relay-channel-bytes.js";
import type { RelayCrypto } from "./dozo-relay-channel-types.js";

// The channel's primitives on WebCrypto (see dozo-relay-channel.ts).

/** The channel's primitives on WebCrypto (Node, browsers, Electron). */
export function webRelayCrypto(crypto: typeof globalThis.crypto = globalThis.crypto): RelayCrypto {
  const { subtle } = crypto;
  const X25519 = { name: "X25519" };
  return {
    randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
    async generateKeyPair() {
      const pair = (await subtle.generateKey(X25519, true, ["deriveBits"])) as {
        privateKey: Parameters<typeof subtle.exportKey>[1];
      };
      const jwk = await subtle.exportKey("jwk", pair.privateKey);
      return {
        publicKey: decodeRelayBytes(String(jwk.x)),
        privateKey: decodeRelayBytes(String(jwk.d)),
      };
    },
    async dh(own, peerPublicKey) {
      const jwk = {
        kty: "OKP",
        crv: "X25519",
        x: encodeRelayBytes(own.publicKey),
        d: encodeRelayBytes(own.privateKey),
      };
      const privateKey = await subtle.importKey("jwk", jwk, X25519, false, ["deriveBits"]);
      const publicKey = await subtle.importKey("raw", buffer(peerPublicKey), X25519, false, []);
      return new Uint8Array(
        await subtle.deriveBits({ name: "X25519", public: publicKey }, privateKey, 256),
      );
    },
    async hkdf(ikm, salt, info, length) {
      const key = await subtle.importKey("raw", buffer(ikm), "HKDF", false, ["deriveBits"]);
      const params = { name: "HKDF", hash: "SHA-256", salt: buffer(salt), info: buffer(info) };
      return new Uint8Array(await subtle.deriveBits(params, key, length * 8));
    },
    sha256: async (data) => new Uint8Array(await subtle.digest("SHA-256", buffer(data))),
    async aead(raw) {
      const key = await subtle.importKey("raw", buffer(raw), "AES-GCM", false, [
        "encrypt",
        "decrypt",
      ]);
      const params = (iv: Uint8Array, aad: Uint8Array) => ({
        name: "AES-GCM",
        iv: buffer(iv),
        additionalData: buffer(aad),
      });
      return {
        seal: async (iv, aad, data) =>
          new Uint8Array(await subtle.encrypt(params(iv, aad), key, buffer(data))),
        open: async (iv, aad, data) =>
          new Uint8Array(await subtle.decrypt(params(iv, aad), key, buffer(data))),
      };
    },
  };
}

/** WebCrypto's types want a plain ArrayBuffer behind the view. */
function buffer(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(bytes);
}

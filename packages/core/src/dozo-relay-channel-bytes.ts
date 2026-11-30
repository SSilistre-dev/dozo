import { RELAY_PROTOCOL_VERSION } from "@rakazo/contracts";

// Byte helpers and the sealed channel's fixed sizes and label (see dozo-relay-channel.ts).

export const KEY = 32;
export const TAG = 16;
export const LABEL = utf8(`dozo-relay/${RELAY_PROTOCOL_VERSION}`);

export function encodeRelayBytes(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeRelayBytes(text: string) {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function nonce(counter: number) {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setBigUint64(4, BigInt(counter));
  return iv;
}

export function utf8(text: string) {
  return new TextEncoder().encode(text);
}

export function concat(...parts: ArrayLike<number>[]) {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

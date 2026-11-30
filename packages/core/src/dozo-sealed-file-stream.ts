/**
 * The sealed file as web streams: the chunked AES-GCM seal and open, and the byte queue they share
 * with the archive reader in `dozo-sealed-file.ts`.
 */

import type { SealedDeriveKey, SealedKdf } from "./dozo-sealed-file-format.js";
import {
  readSealedHeader,
  SEALED_CHUNK_BYTES,
  SEALED_DEFAULT_KDF,
  SEALED_HEADER_BYTES,
  SEALED_TAG_BYTES,
  SealedFileError,
  sealedNonce,
  writeSealedHeader,
} from "./dozo-sealed-file-format.js";

/**
 * The web open's one answer to every failure: a wrong password, a changed, cut or foreign file, a
 * cost out of bounds and an archive it never writes all read the same, so a guess learns nothing
 * from how it failed. The local server's Node reader keeps its separate reasons.
 */
export const refused = () =>
  new SealedFileError("wrong-password", "Wrong password, or the file was changed.");

/** Runs one step of an open; whatever it fails with becomes the one refusal. */
async function refusing<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch {
    throw refused();
  }
}

/** Bytes queued as they arrive and taken in the sizes asked for, without one growing copy. */
export class ByteQueue {
  #parts: Uint8Array[] = [];
  length = 0;

  push(bytes: Uint8Array) {
    if (bytes.length === 0) return;
    this.#parts.push(bytes);
    this.length += bytes.length;
  }

  take(count: number): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(count);
    let at = 0;
    let used = 0;
    while (at < count) {
      const head = this.#parts[used] as Uint8Array;
      const part = head.subarray(0, count - at);
      out.set(part, at);
      at += part.length;
      if (part.length === head.length) used++;
      else this.#parts[used] = head.subarray(part.length);
    }
    // Once per take, so a stream of tiny pieces costs no more than a few large ones.
    this.#parts.splice(0, used);
    this.length -= count;
    return out;
  }
}

function aesKey(bytes: Uint8Array, use: "encrypt" | "decrypt"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", new Uint8Array(bytes), "AES-GCM", false, [use]);
}

/** Plaintext in, the sealed file out (header first). */
export function sealStream(
  password: string,
  deriveKey: SealedDeriveKey,
  kdf: SealedKdf = SEALED_DEFAULT_KDF,
): TransformStream<Uint8Array, Uint8Array> {
  const pending = new ByteQueue();
  let header = new Uint8Array(0);
  let key: CryptoKey | undefined;
  let counter = 0n;
  const seal = async (plain: Uint8Array<ArrayBuffer>, last: boolean) => {
    const iv = sealedNonce(counter++, last);
    const params = { name: "AES-GCM", iv, additionalData: header };
    return new Uint8Array(await crypto.subtle.encrypt(params, key as CryptoKey, plain));
  };
  return new TransformStream({
    async start(controller) {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      header = writeSealedHeader(kdf, salt);
      key = await aesKey(await deriveKey(password.normalize("NFC"), salt, kdf), "encrypt");
      controller.enqueue(header);
    },
    async transform(chunk, controller) {
      pending.push(chunk);
      // A full chunk is sealed only once more follows: the last chunk carries the flag.
      while (pending.length > SEALED_CHUNK_BYTES) {
        controller.enqueue(await seal(pending.take(SEALED_CHUNK_BYTES), false));
      }
    },
    async flush(controller) {
      controller.enqueue(await seal(pending.take(pending.length), true));
    },
  });
}

/**
 * The sealed file in, plaintext out; a wrong password or any change to the file fails it with the
 * one refusal.
 */
export function openStream(
  password: string,
  deriveKey: SealedDeriveKey,
): TransformStream<Uint8Array, Uint8Array> {
  const pending = new ByteQueue();
  let header: Uint8Array<ArrayBuffer> | undefined;
  let key: CryptoKey | undefined;
  let counter = 0n;
  const open = async (sealed: Uint8Array<ArrayBuffer>, last: boolean) => {
    if (!key || !header || sealed.length < SEALED_TAG_BYTES) throw refused();
    const params = { name: "AES-GCM", iv: sealedNonce(counter++, last), additionalData: header };
    return new Uint8Array(await crypto.subtle.decrypt(params, key, sealed));
  };
  return new TransformStream({
    transform: (chunk, controller) =>
      refusing(async () => {
        pending.push(chunk);
        if (!header) {
          if (pending.length < SEALED_HEADER_BYTES) return;
          header = pending.take(SEALED_HEADER_BYTES);
          const { kdf, salt } = readSealedHeader(header);
          key = await aesKey(await deriveKey(password.normalize("NFC"), salt, kdf), "decrypt");
        }
        while (pending.length > SEALED_CHUNK_BYTES + SEALED_TAG_BYTES) {
          const sealed = pending.take(SEALED_CHUNK_BYTES + SEALED_TAG_BYTES);
          controller.enqueue(await open(sealed, false));
        }
      }),
    flush: (controller) =>
      refusing(async () => {
        if (!header) throw refused();
        controller.enqueue(await open(pending.take(pending.length), true));
      }),
  });
}

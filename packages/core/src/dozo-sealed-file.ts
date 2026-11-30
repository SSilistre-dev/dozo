/**
 * The password-sealed backup file, defined once: the local server's backup
 * (`packages/adapters/src/dozo-local-backup-format.ts`, Node streams) and the account backup made
 * in the browser (this file's web codec) write and read the same bytes. Layout, limits and why
 * each piece was chosen: `dozo/server-bundle/README.md`, "Backup file".
 *
 * Header (28 bytes): magic `DOZOBAK\n`, format 1, scrypt log2(N), r, p, 16-byte salt. The key is
 * scrypt(NFC password, salt) and is new for every file. The body is gzip of the archive, cut into
 * 64 KiB chunks, each sealed with AES-256-GCM under the nonce (chunk counter, last-chunk flag)
 * with the header as associated data, so a chunk cannot be reordered, dropped, cut off at the end
 * or moved to another file without the open failing.
 *
 * Archive: entries of a 4-byte big-endian length, a JSON header (`path`, `kind`, `size`, `mode`)
 * and, for a file, its bytes; a zero length ends it.
 *
 * Web APIs only (WebCrypto, compression and WHATWG streams). scrypt is not one of them, so the
 * caller passes it in as `deriveKey`.
 */

import type { SealedDeriveKey, SealedKdf } from "./dozo-sealed-file-format.js";
import {
  encodeSealedEntryHead,
  parseSealedEntryHead,
  SEALED_DEFAULT_KDF,
  SEALED_MAX_ENTRY_HEADER,
  sealedDamaged,
} from "./dozo-sealed-file-format.js";
import { ByteQueue, openStream, refused, sealStream } from "./dozo-sealed-file-stream.js";

export type { SealedDeriveKey, SealedFailure, SealedKdf } from "./dozo-sealed-file-format.js";
export {
  encodeSealedEntryHead,
  parseSealedEntryHead,
  readSealedHeader,
  SEALED_CHUNK_BYTES,
  SEALED_DEFAULT_KDF,
  SEALED_HEADER_BYTES,
  SEALED_MAX_ENTRY_HEADER,
  SEALED_TAG_BYTES,
  SealedFileError,
  sealedDamaged,
  sealedEntryPath,
  sealedNonce,
  writeSealedHeader,
} from "./dozo-sealed-file-format.js";
export { openStream, sealStream } from "./dozo-sealed-file-stream.js";

/** The one entry of an account backup made in the browser: the account export's zip. */
export const SEALED_ACCOUNT_ENTRY = "account-export.zip";
/** The account import's body limit, `ACCOUNT_IMPORT_LIMITS.bodyBytes` in `apps/api/src/account/account-import.ts`. */
export const SEALED_ACCOUNT_MAX_BYTES = 4 * 1024 ** 3;
/** The largest sealed account backup: the zip and room for the header, tags, gzip and entry head. */
export const SEALED_ACCOUNT_FILE_MAX_BYTES = SEALED_ACCOUNT_MAX_BYTES + 16 * 1024 ** 2;

/**
 * The shortest password a new backup is sealed with, wherever one is made: Settings > Data, the
 * local server's backup command and the desktop app's Back Up window (`dozo/desktop/src/backup.rs`
 * holds the same number; a test there reads it from here). Not the account password's policy.
 */
export const SEALED_MIN_PASSWORD_LENGTH = 12;
/** Backups made before were sealed with 8 or more: opening one still takes that. */
export const SEALED_OPEN_MIN_PASSWORD_LENGTH = 8;

/** gzip as a byte transform: its types take only ArrayBuffer-backed bytes, which every chunk here is. */
function gzip(stream: CompressionStream | DecompressionStream) {
  return stream as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
}

function streamOf(source: AsyncIterator<Uint8Array>): ReadableStream<Uint8Array> {
  return new ReadableStream({
    async pull(controller) {
      const { value, done } = await source.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    async cancel(reason) {
      await source.return?.(reason);
    },
  });
}

async function* oneFileArchive(
  file: { path: string; size: number; mode: number },
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  yield encodeSealedEntryHead({ kind: "file", ...file });
  const reader = body.getReader();
  let left = file.size;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value.length > left) throw new Error(`${file.path} grew while it was backed up`);
    left -= value.length;
    yield value;
  }
  if (left !== 0) throw new Error(`${file.path} shrank while it was backed up`);
  yield new Uint8Array(4);
}

/** Plaintext pulled off a stream, never more in total than the archive may hold. */
class LimitedReader {
  #queue = new ByteQueue();
  #pulled = 0;
  constructor(
    private readonly reader: ReadableStreamDefaultReader<Uint8Array>,
    public limit: number,
  ) {}

  async #fill(): Promise<boolean> {
    const { value, done } = await this.reader.read();
    if (done) return false;
    this.#pulled += value.length;
    // An inflated body larger than the entry it claims stops here, not when it runs out.
    if (this.#pulled > this.limit) throw sealedDamaged();
    this.#queue.push(value);
    return true;
  }

  async exactly(count: number): Promise<Uint8Array<ArrayBuffer>> {
    while (this.#queue.length < count) if (!(await this.#fill())) throw sealedDamaged();
    return this.#queue.take(count);
  }

  async length(): Promise<number> {
    return new DataView((await this.exactly(4)).buffer).getUint32(0);
  }

  async *take(count: number): AsyncGenerator<Uint8Array> {
    let left = count;
    while (left > 0) {
      if (this.#queue.length === 0 && !(await this.#fill())) throw sealedDamaged();
      const part = this.#queue.take(Math.min(left, this.#queue.length));
      left -= part.length;
      yield part;
    }
  }

  async atEnd(): Promise<boolean> {
    while (this.#queue.length === 0) if (!(await this.#fill())) return true;
    return false;
  }
}

/**
 * The bytes of the archive's one file entry, which must be `expected.path` and at most
 * `expected.maxSize` bytes, followed by the end marker and nothing else. It returns only once the
 * stream has ended, so only a caller that read to the end has a checked file.
 */
async function* oneFileOf(
  plain: ReadableStream<Uint8Array>,
  expected: { path: string; maxSize: number },
): AsyncGenerator<Uint8Array> {
  const reader = plain.getReader();
  const bytes = new LimitedReader(reader, 8 + SEALED_MAX_ENTRY_HEADER + expected.maxSize);
  let finished = false;
  try {
    const length = await bytes.length();
    if (length === 0 || length > SEALED_MAX_ENTRY_HEADER) throw sealedDamaged();
    const head = parseSealedEntryHead(await bytes.exactly(length));
    if (head.kind !== "file" || head.path !== expected.path || head.size > expected.maxSize) {
      throw sealedDamaged();
    }
    bytes.limit = 8 + length + head.size;
    yield* bytes.take(head.size);
    if ((await bytes.length()) !== 0 || !(await bytes.atEnd())) throw sealedDamaged();
    finished = true;
  } finally {
    // Stops reading the file: a failure, or a caller that gave up, needs none of the rest. On a
    // stream that already failed this rejects with that same failure, which is what is thrown.
    if (!finished) await reader.cancel();
  }
}

/** One file, archived, compressed and sealed: the account backup made in the browser. */
export function sealOneFile(
  file: { path: string; size: number; mode: number },
  body: ReadableStream<Uint8Array>,
  password: string,
  deriveKey: SealedDeriveKey,
  kdf: SealedKdf = SEALED_DEFAULT_KDF,
): ReadableStream<Uint8Array> {
  return streamOf(oneFileArchive(file, body))
    .pipeThrough(gzip(new CompressionStream("gzip")))
    .pipeThrough(sealStream(password, deriveKey, kdf));
}

/**
 * Opens a file `sealOneFile` made and yields its one entry's bytes. Every failure is a
 * `SealedFileError`. The file is checked whole (last chunk, archive end) only when this returns:
 * use nothing it yielded before that.
 */
export async function* openOneFile(
  sealed: ReadableStream<Uint8Array>,
  password: string,
  deriveKey: SealedDeriveKey,
  expected: { path: string; maxSize: number },
): AsyncGenerator<Uint8Array> {
  const plain = sealed
    .pipeThrough(openStream(password, deriveKey))
    .pipeThrough(gzip(new DecompressionStream("gzip")));
  try {
    yield* oneFileOf(plain, expected);
  } catch {
    throw refused();
  }
}

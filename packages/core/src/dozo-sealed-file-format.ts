/**
 * The sealed backup file's layout: header, nonce, entry paths and entry heads, plus the error
 * every reader throws. Pure byte handling with no streams; `dozo-sealed-file.ts` describes the
 * whole file.
 */

export const SEALED_MAGIC = /* @__PURE__ */ Uint8Array.of(68, 79, 90, 79, 66, 65, 75, 10);
export const SEALED_FORMAT = 1;
export const SEALED_HEADER_BYTES = 28;
export const SEALED_CHUNK_BYTES = 64 * 1024;
export const SEALED_TAG_BYTES = 16;
export const SEALED_MAX_ENTRY_HEADER = 64 * 1024;

export type SealedKdf = { logN: number; r: number; p: number };
/** 128 MiB of memory and well under a second: the strength the file is written with. */
export const SEALED_DEFAULT_KDF: SealedKdf = { logN: 17, r: 8, p: 1 };

/** scrypt(password, salt) with the file's parameters, 32 bytes. The password is already NFC. */
export type SealedDeriveKey = (
  password: string,
  salt: Uint8Array,
  kdf: SealedKdf,
) => Promise<Uint8Array>;

export type SealedFailure = "not-a-backup" | "wrong-password" | "damaged";

export class SealedFileError extends Error {
  constructor(
    readonly reason: SealedFailure,
    message: string,
  ) {
    super(message);
  }
}

export const sealedDamaged = () =>
  new SealedFileError("damaged", "The backup file is damaged or incomplete.");
const notABackup = () => new SealedFileError("not-a-backup", "This is not a Dozo backup file.");

export function writeSealedHeader(kdf: SealedKdf, salt: Uint8Array): Uint8Array<ArrayBuffer> {
  const header = new Uint8Array(SEALED_HEADER_BYTES);
  header.set(SEALED_MAGIC);
  header.set([SEALED_FORMAT, kdf.logN, kdf.r, kdf.p], SEALED_MAGIC.length);
  header.set(salt.subarray(0, 16), SEALED_MAGIC.length + 4);
  return header;
}

/** Checks the header before any key is derived: a crafted cost cannot ask for gigabytes. */
export function readSealedHeader(bytes: Uint8Array): { kdf: SealedKdf; salt: Uint8Array } {
  if (bytes.length < SEALED_HEADER_BYTES || SEALED_MAGIC.some((byte, at) => bytes[at] !== byte)) {
    throw notABackup();
  }
  const [format, logN, r, p] = bytes.subarray(SEALED_MAGIC.length, SEALED_MAGIC.length + 4);
  if (format !== SEALED_FORMAT) {
    throw new SealedFileError(
      "not-a-backup",
      "This backup file is from a newer Dozo. Update Dozo, then restore it.",
    );
  }
  if (logN === undefined || logN < 15 || logN > 18 || r !== 8 || p !== 1) throw sealedDamaged();
  return {
    kdf: { logN, r, p },
    salt: bytes.subarray(SEALED_MAGIC.length + 4, SEALED_HEADER_BYTES),
  };
}

/** The chunk counter as 11 big-endian bytes, then 1 on the last chunk and 0 before it. */
export function sealedNonce(counter: bigint, last: boolean): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(12);
  new DataView(bytes.buffer).setBigUint64(3, counter);
  bytes[11] = last ? 1 : 0;
  return bytes;
}

/** A relative path of plain names: no `..`, `.`, empty part, absolute start or backslash. */
export function sealedEntryPath(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096) throw sealedDamaged();
  if (value.includes("\\") || value.includes("\0") || value.startsWith("/")) throw sealedDamaged();
  if (value.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw sealedDamaged();
  }
  return value;
}

export type SealedEntryHead =
  | { path: string; kind: "dir" }
  | { path: string; kind: "file"; size: number; mode: number };

/** An entry's length prefix and JSON header, as the archive holds them. */
export function encodeSealedEntryHead(head: SealedEntryHead): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(
    JSON.stringify(
      head.kind === "file"
        ? { path: head.path, kind: "file", size: head.size, mode: head.mode & 0o777 }
        : { path: head.path, kind: "dir" },
    ),
  );
  const bytes = new Uint8Array(4 + json.length);
  new DataView(bytes.buffer).setUint32(0, json.length);
  bytes.set(json, 4);
  return bytes;
}

/** An entry's JSON header, checked; a file keeps only the owner's bits (0600 or 0700). */
export function parseSealedEntryHead(json: Uint8Array): {
  path: string;
  kind: "dir" | "file";
  size: number;
  mode: number;
} {
  let head: Record<string, unknown>;
  try {
    head = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(json));
  } catch {
    throw sealedDamaged();
  }
  const name = sealedEntryPath(head?.path);
  if (head.kind === "dir") return { path: name, kind: "dir", size: 0, mode: 0o700 };
  const { size, mode } = head;
  if (head.kind !== "file" || !Number.isSafeInteger(size) || (size as number) < 0) {
    throw sealedDamaged();
  }
  if (!Number.isInteger(mode)) throw sealedDamaged();
  return {
    path: name,
    kind: "file",
    size: size as number,
    mode: (mode as number) & 0o100 ? 0o700 : 0o600,
  };
}

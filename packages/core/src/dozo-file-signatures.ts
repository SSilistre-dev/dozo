import type { DozoFileCheck } from "@rakazo/contracts";
import { dozoFileCheck, dozoMimeTypeForName, isSameFileFamily } from "@rakazo/contracts";
import { hasControlCharacter, validateCalendarContent } from "./dozo-calendar-file.js";
import { AttachmentValidationError, inferAttachmentMimeType } from "./messages/attachments.js";

const ascii = (bytes: Uint8Array, offset: number, text: string): boolean =>
  bytes.byteLength >= offset + text.length &&
  [...text].every((char, index) => bytes[offset + index] === char.charCodeAt(0));

const hasAscii = (bytes: Uint8Array, text: string): boolean =>
  new TextDecoder("latin1").decode(bytes).includes(text);

const startsWithBytes = (bytes: Uint8Array, expected: number[]): boolean =>
  bytes.byteLength >= expected.length && expected.every((byte, index) => bytes[index] === byte);

function decodeText(bytes: Uint8Array): string | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return hasControlCharacter(text) ? undefined : text;
  } catch {
    return undefined;
  }
}

const HTML_START = /^\s*(<!doctype\s+html|<html[\s>])/i;
const SVG_START =
  /^\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*(<!doctype\s+svg[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i;

type ContentCheck = {
  /** Omitted when a bad byte anywhere can invalidate the file. */
  prefixBytes?: number;
  matches: (bytes: Uint8Array, mimeType: string) => boolean;
};

function asciiSignature(offset: number, text: string): ContentCheck {
  return { prefixBytes: offset + text.length, matches: (bytes) => ascii(bytes, offset, text) };
}

const zipWithMimeType: ContentCheck = {
  prefixBytes: 200,
  matches: (bytes, mimeType) =>
    startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04]) &&
    ascii(bytes, 30, "mimetype") &&
    hasAscii(bytes, mimeType),
};

const BMP_HEADER_BYTES = 26;
const checks: Record<DozoFileCheck, ContentCheck> = {
  calendar: {
    matches(bytes, mimeType) {
      validateCalendarContent(mimeType, bytes);
      return true;
    },
  },
  vcard: {
    matches(bytes) {
      const text = decodeText(bytes);
      return text !== undefined && /^\s*BEGIN:VCARD/i.test(text) && /^END:VCARD\s*$/im.test(text);
    },
  },
  text: { matches: (bytes) => decodeText(bytes) !== undefined },
  xml: {
    matches(bytes) {
      const text = decodeText(bytes);
      return text !== undefined && /^\s*</.test(text) && !HTML_START.test(text);
    },
  },
  svg: {
    matches(bytes) {
      const text = decodeText(bytes);
      return text !== undefined && SVG_START.test(text);
    },
  },
  rtf: { matches: (bytes) => ascii(bytes, 0, "{\\rtf") },
  avif: {
    prefixBytes: 32,
    matches: (bytes) =>
      ascii(bytes, 4, "ftyp") && (hasAscii(bytes, "avif") || hasAscii(bytes, "avis")),
  },
  bmp: {
    prefixBytes: BMP_HEADER_BYTES,
    matches: (bytes) => ascii(bytes, 0, "BM") && bytes.byteLength >= BMP_HEADER_BYTES,
  },
  tiff: {
    prefixBytes: 4,
    matches: (bytes) =>
      startsWithBytes(bytes, [0x49, 0x49, 0x2a, 0x00]) ||
      startsWithBytes(bytes, [0x4d, 0x4d, 0x00, 0x2a]),
  },
  flac: asciiSignature(0, "fLaC"),
  aac: {
    prefixBytes: 3,
    matches: (bytes) =>
      ((bytes[0] ?? 0) === 0xff && ((bytes[1] ?? 0) & 0xf6) === 0xf0) || ascii(bytes, 0, "ID3"),
  },
  opus: {
    prefixBytes: 128,
    matches: (bytes) => ascii(bytes, 0, "OggS") && hasAscii(bytes, "OpusHead"),
  },
  webm: {
    prefixBytes: 64,
    matches: (bytes) => startsWithBytes(bytes, [0x1a, 0x45, 0xdf, 0xa3]) && hasAscii(bytes, "webm"),
  },
  opendocument: zipWithMimeType,
  epub: zipWithMimeType,
  tar: asciiSignature(257, "ustar"),
  gzip: { prefixBytes: 3, matches: (bytes) => startsWithBytes(bytes, [0x1f, 0x8b, 0x08]) },
};

/** A bounded signature uses the same window for a stream and a file already in memory. */
export function dozoSignatureBytes(check: DozoFileCheck): number | undefined {
  return checks[check].prefixBytes;
}

/**
 * Refuses an attachment of a fork-added type whose bytes are not that type, or whose name's
 * extension names another type. The bytes decide, not what the sender reported. Upstream's types
 * pass untouched (their rules are unchanged).
 */
export function validateAttachmentContent(mimeType: string, bytes: Uint8Array, name = ""): void {
  const type = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const check = dozoFileCheck(type);
  if (!check) return;
  const named = name ? (dozoMimeTypeForName(name) ?? inferAttachmentMimeType(name)) : null;
  if (named && !isSameFileFamily(named, type)) {
    throw new AttachmentValidationError("File type does not match its extension");
  }
  const { prefixBytes, matches } = checks[check];
  if (!matches(bytes.subarray(0, prefixBytes), type)) {
    throw new AttachmentValidationError("File content does not match its type");
  }
}

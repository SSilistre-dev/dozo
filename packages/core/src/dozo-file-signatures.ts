import type { DozoFileCheck } from "@rakazo/contracts";
import { dozoFileCheck, dozoMimeTypeForName, isSameFileFamily } from "@rakazo/contracts";
import { hasControlCharacter, validateCalendarContent } from "./dozo-calendar-file.js";
import { AttachmentValidationError, inferAttachmentMimeType } from "./messages/attachments.js";

const ascii = (bytes: Uint8Array, offset: number, text: string): boolean =>
  bytes.byteLength >= offset + text.length &&
  [...text].every((char, index) => bytes[offset + index] === char.charCodeAt(0));

const hasAsciiWithin = (bytes: Uint8Array, text: string, end: number): boolean => {
  const head = bytes.subarray(0, end);
  return new TextDecoder("latin1").decode(head).includes(text);
};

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

/** Whether the bytes carry the signature of a binary type, or are well-formed text for a text one. */
function matchesCheck(check: DozoFileCheck, mimeType: string, bytes: Uint8Array): boolean {
  switch (check) {
    case "calendar":
      validateCalendarContent(mimeType, bytes);
      return true;
    case "vcard": {
      const text = decodeText(bytes);
      return text !== undefined && /^\s*BEGIN:VCARD/i.test(text) && /^END:VCARD\s*$/im.test(text);
    }
    case "text":
      return decodeText(bytes) !== undefined;
    case "xml": {
      const text = decodeText(bytes);
      return text !== undefined && /^\s*</.test(text) && !HTML_START.test(text);
    }
    case "svg": {
      const text = decodeText(bytes);
      return text !== undefined && SVG_START.test(text);
    }
    case "avif":
      return (
        ascii(bytes, 4, "ftyp") &&
        (hasAsciiWithin(bytes, "avif", 32) || hasAsciiWithin(bytes, "avis", 32))
      );
    case "bmp":
      return ascii(bytes, 0, "BM") && bytes.byteLength >= 26;
    case "tiff":
      return (
        startsWithBytes(bytes, [0x49, 0x49, 0x2a, 0x00]) ||
        startsWithBytes(bytes, [0x4d, 0x4d, 0x00, 0x2a])
      );
    case "flac":
      return ascii(bytes, 0, "fLaC");
    case "aac":
      return (
        ((bytes[0] ?? 0) === 0xff && ((bytes[1] ?? 0) & 0xf6) === 0xf0) || ascii(bytes, 0, "ID3")
      );
    case "opus":
      return ascii(bytes, 0, "OggS") && hasAsciiWithin(bytes, "OpusHead", 128);
    case "webm":
      return startsWithBytes(bytes, [0x1a, 0x45, 0xdf, 0xa3]) && hasAsciiWithin(bytes, "webm", 64);
    case "rtf":
      return ascii(bytes, 0, "{\\rtf");
    case "opendocument":
      return (
        startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04]) &&
        ascii(bytes, 30, "mimetype") &&
        hasAsciiWithin(bytes, mimeType, 200)
      );
    case "epub":
      return (
        startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04]) &&
        ascii(bytes, 30, "mimetype") &&
        hasAsciiWithin(bytes, "application/epub+zip", 200)
      );
    case "tar":
      return ascii(bytes, 257, "ustar");
    case "gzip":
      return startsWithBytes(bytes, [0x1f, 0x8b, 0x08]);
  }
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
  if (!matchesCheck(check, type, bytes)) {
    throw new AttachmentValidationError(
      check === "calendar" ? "File is not a calendar" : "File content does not match its type",
    );
  }
}

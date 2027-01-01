import type { DozoFileMimeType } from "@rakazo/contracts";
import { DOZO_FILE_TYPES } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { validateAttachmentContent } from "./dozo-file-signatures.js";
import { AttachmentValidationError, inferAttachmentMimeType } from "./messages/attachments.js";

const text = (value: string) => new TextEncoder().encode(value);
const padded = (head: number[] | string, length = 600) => {
  const bytes = new Uint8Array(length);
  const headBytes = typeof head === "string" ? [...head].map((char) => char.charCodeAt(0)) : head;
  bytes.set(headBytes);
  return bytes;
};
const at = (offset: number, value: string, length = 600) => {
  const bytes = new Uint8Array(length);
  bytes.set(
    [...value].map((char) => char.charCodeAt(0)),
    offset,
  );
  return bytes;
};
const zipWith = (mimeType: string) => {
  const bytes = new Uint8Array(300);
  bytes.set([0x50, 0x4b, 0x03, 0x04]);
  bytes.set(
    [...`mimetype${mimeType}`].map((char) => char.charCodeAt(0)),
    30,
  );
  return bytes;
};
const calendar = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:x\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

/** One valid file of every type the fork adds: a type with no sample here fails the test below. */
const VALID: Record<DozoFileMimeType, Uint8Array> = {
  "text/calendar": text(calendar),
  "text/vcard": text("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ana\r\nEND:VCARD\r\n"),
  "text/tab-separated-values": text("a\tb\n1\t2\n"),
  "application/xml": text('<?xml version="1.0"?><root/>'),
  "application/yaml": text("a: 1\n"),
  "application/x-yaml": text("a: 1\n"),
  "text/x-log": text("2026-12-01 started\n"),
  "application/sql": text("select 1;\n"),
  "text/x-python": text("print('hi')\n"),
  "text/javascript": text("console.log(1)\n"),
  "text/x-typescript": text("const a: number = 1\n"),
  "text/x-tsx": text("export const A = () => <b/>\n"),
  "text/x-jsx": text("export const A = () => <b/>\n"),
  "text/x-go": text("package main\n"),
  "text/x-rust": text("fn main() {}\n"),
  "text/x-java": text("class A {}\n"),
  "text/x-kotlin": text("fun main() {}\n"),
  "text/x-swift": text("print(1)\n"),
  "text/x-c": text("int main(){}\n"),
  "text/x-c-header": text("#pragma once\n"),
  "text/x-c++": text("int main(){}\n"),
  "text/x-ruby": text("puts 1\n"),
  "text/x-php": text("<?php echo 1;\n"),
  "text/x-shellscript": text("#!/bin/sh\necho hi\n"),
  "text/css": text("a { color: red }\n"),
  "application/rtf": text("{\\rtf1\\ansi hello}"),
  "application/vnd.oasis.opendocument.text": zipWith("application/vnd.oasis.opendocument.text"),
  "application/vnd.oasis.opendocument.spreadsheet": zipWith(
    "application/vnd.oasis.opendocument.spreadsheet",
  ),
  "application/vnd.oasis.opendocument.presentation": zipWith(
    "application/vnd.oasis.opendocument.presentation",
  ),
  "application/epub+zip": zipWith("application/epub+zip"),
  "image/avif": at(4, "ftypavif"),
  "image/bmp": padded("BM", 40),
  "image/tiff": padded([0x49, 0x49, 0x2a, 0x00]),
  "image/svg+xml": text('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'),
  "audio/flac": padded("fLaC"),
  "audio/aac": padded([0xff, 0xf1, 0x50]),
  "audio/opus": (() => {
    const bytes = padded("OggS");
    bytes.set(
      [..."OpusHead"].map((char) => char.charCodeAt(0)),
      28,
    );
    return bytes;
  })(),
  "audio/webm": (() => {
    const bytes = padded([0x1a, 0x45, 0xdf, 0xa3]);
    bytes.set(
      [..."webm"].map((char) => char.charCodeAt(0)),
      24,
    );
    return bytes;
  })(),
  "video/webm": (() => {
    const bytes = padded([0x1a, 0x45, 0xdf, 0xa3]);
    bytes.set(
      [..."webm"].map((char) => char.charCodeAt(0)),
      24,
    );
    return bytes;
  })(),
  "application/x-tar": at(257, "ustar"),
  "application/gzip": padded([0x1f, 0x8b, 0x08, 0x00]),
};

describe("validateAttachmentContent", () => {
  it.each(Object.keys(DOZO_FILE_TYPES) as DozoFileMimeType[])("accepts a real %s", (mimeType) => {
    expect(VALID[mimeType], `no sample for ${mimeType}`).toBeDefined();
    const extension = DOZO_FILE_TYPES[mimeType].extensions[0];
    expect(() =>
      validateAttachmentContent(mimeType, VALID[mimeType], `file${extension}`),
    ).not.toThrow();
  });

  it("refuses every type when the bytes are something else", () => {
    const html = text("<!doctype html><script>alert(1)</script>");
    const png = padded([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff], 64);
    for (const mimeType of Object.keys(DOZO_FILE_TYPES) as DozoFileMimeType[]) {
      const check = DOZO_FILE_TYPES[mimeType].check;
      // Plain text of any language has no signature: only binary content disqualifies it.
      const samples = check === "text" ? [png] : [html, png];
      for (const sample of samples) {
        expect(() => validateAttachmentContent(mimeType, sample), mimeType).toThrow(
          AttachmentValidationError,
        );
      }
    }
  });

  it("refuses a script file with control characters or invalid UTF-8", () => {
    expect(() => validateAttachmentContent("text/x-python", text("a\u0000b"))).toThrow(
      AttachmentValidationError,
    );
    expect(() =>
      validateAttachmentContent("text/x-python", new Uint8Array([0x61, 0xc3, 0x28])),
    ).toThrow(AttachmentValidationError);
  });

  it.each([
    ["image/avif", 8, "avif", 32],
    ["audio/opus", 4, "OpusHead", 128],
    ["video/webm", 4, "webm", 64],
    ["application/epub+zip", 38, "application/epub+zip", 200],
    ["application/vnd.oasis.opendocument.text", 38, "application/vnd.oasis.opendocument.text", 200],
  ] as const)("checks the last allowed signature byte of %s", (type, start, marker, end) => {
    const sample = (offset: number) => {
      const bytes = at(offset, marker);
      bytes.set(VALID[type].subarray(0, start));
      return bytes;
    };
    const last = end - marker.length;
    expect(() => validateAttachmentContent(type, sample(last))).not.toThrow();
    expect(() => validateAttachmentContent(type, sample(last + 1))).toThrow(
      AttachmentValidationError,
    );
  });

  it("refuses a type that does not match the file's extension", () => {
    expect(() =>
      validateAttachmentContent("application/gzip", VALID["application/gzip"], "a.zip"),
    ).toThrow("does not match its extension");
    expect(() =>
      validateAttachmentContent("text/x-python", VALID["text/x-python"], "a.png"),
    ).toThrow("does not match its extension");
    expect(() =>
      validateAttachmentContent("text/x-python", VALID["text/x-python"], "a.js"),
    ).toThrow("does not match its extension");
    expect(() =>
      validateAttachmentContent("application/gzip", VALID["application/gzip"], "a.tgz"),
    ).not.toThrow();
    expect(() =>
      validateAttachmentContent("application/gzip", VALID["application/gzip"], "no-extension"),
    ).not.toThrow();
  });

  it("refuses HTML as an SVG or XML, and an SVG without a root element", () => {
    expect(() =>
      validateAttachmentContent("application/xml", text("<html><body/></html>")),
    ).toThrow();
    expect(() => validateAttachmentContent("image/svg+xml", text("<html><svg/></html>"))).toThrow();
    expect(() => validateAttachmentContent("image/svg+xml", text("<a/>"))).toThrow();
  });

  it("leaves upstream's types alone", () => {
    expect(() => validateAttachmentContent("text/html", text("<html/>"), "a.html")).not.toThrow();
    expect(() => validateAttachmentContent("image/png", new Uint8Array(1), "a.png")).not.toThrow();
  });
});

describe("the extension decides", () => {
  it("names a fork type from its extension, also over a generic reported type", () => {
    expect(inferAttachmentMimeType("run.py", "text/plain")).toBe("text/x-python");
    expect(inferAttachmentMimeType("run.py")).toBe("text/x-python");
    expect(inferAttachmentMimeType("notes.TSV", "application/octet-stream")).toBe(
      "text/tab-separated-values",
    );
    expect(inferAttachmentMimeType("a.tgz")).toBe("application/gzip");
    expect(inferAttachmentMimeType("a.tif")).toBe("image/tiff");
    expect(inferAttachmentMimeType("a.svg", "image/svg+xml")).toBe("image/svg+xml");
    expect(inferAttachmentMimeType("a.docm")).toBeNull();
    expect(inferAttachmentMimeType("a.doc")).toBeNull();
  });
});

describe("a real file the sender reported as a neighbouring type", () => {
  it("keeps an M4A an MP4 audio container whatever codec the browser reports", () => {
    expect(inferAttachmentMimeType("clip.m4a", "audio/aac")).toBe("audio/mp4");
    expect(inferAttachmentMimeType("clip.M4A", "audio/x-m4a")).toBe("audio/mp4");
    expect(inferAttachmentMimeType("clip.aac", "audio/aac")).toBe("audio/aac");
  });

  const FAMILY_CASES: Array<[DozoFileMimeType, string]> = [
    ["audio/opus", "rec.ogg"],
    ["application/x-yaml", "a.yaml"],
    ["application/yaml", "a.yml"],
    ["audio/webm", "recording.webm"],
    ["video/webm", "recording.weba"],
  ];
  it.each(FAMILY_CASES)("accepts %s named %s", (mimeType, name) => {
    expect(() => validateAttachmentContent(mimeType, VALID[mimeType], name)).not.toThrow();
  });

  it("still refuses a name that belongs to another family", () => {
    expect(() => validateAttachmentContent("audio/opus", VALID["audio/opus"], "a.flac")).toThrow(
      "does not match its extension",
    );
    expect(() => validateAttachmentContent("audio/webm", VALID["audio/webm"], "a.mp4")).toThrow(
      "does not match its extension",
    );
  });
});

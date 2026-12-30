import { describe, expect, it } from "vitest";
import {
  ATTACHMENT_ALLOWED_MIME_TYPES,
  artifactPreviewKind,
  isAllowedAttachmentMimeType,
  isAttachmentImageMimeType,
} from "./attachments.js";
import {
  DOZO_FILE_EXTENSIONS,
  DOZO_FILE_TYPES,
  dozoDownloadMimeType,
  dozoFileCheck,
} from "./dozo-file-types.js";

describe("the fork's added attachment types", () => {
  it("are all allowed, and none is an image the app renders inline", () => {
    for (const mimeType of Object.keys(DOZO_FILE_TYPES)) {
      expect(isAllowedAttachmentMimeType(mimeType), mimeType).toBe(true);
      expect(ATTACHMENT_ALLOWED_MIME_TYPES).toContain(mimeType);
      expect(isAttachmentImageMimeType(mimeType), mimeType).toBe(false);
    }
  });

  it("never add a macro-enabled Office type", () => {
    for (const extension of [".docm", ".xlsm", ".pptm", ".doc", ".ppt"]) {
      expect(DOZO_FILE_EXTENSIONS).not.toContain(extension);
    }
  });

  it("keeps one TSV type and the text safety checks after upstream added TSV", () => {
    const tsv = "text/tab-separated-values";
    expect(ATTACHMENT_ALLOWED_MIME_TYPES.filter((type) => type === tsv)).toHaveLength(1);
    expect(DOZO_FILE_EXTENSIONS).not.toContain(".tsv");
    expect(dozoFileCheck(tsv)).toBe("text");
    expect(dozoDownloadMimeType(tsv)).toBe("text/plain; charset=utf-8");
  });

  it("preview as text only when they are text; a calendar, a contact and the rest open elsewhere", () => {
    expect(artifactPreviewKind("text/calendar")).toBe("none");
    expect(artifactPreviewKind("text/calendar; charset=utf-8")).toBe("none");
    expect(artifactPreviewKind("text/vcard")).toBe("none");
    for (const mimeType of [
      "text/x-python",
      "text/tab-separated-values",
      "application/xml",
      "application/yaml",
      "application/x-yaml",
      "application/sql",
      "text/x-log",
      "text/css",
    ]) {
      expect(artifactPreviewKind(mimeType), mimeType).toBe("text");
    }
    for (const mimeType of [
      "image/svg+xml",
      "image/bmp",
      "audio/flac",
      "application/gzip",
      "application/epub+zip",
    ]) {
      expect(artifactPreviewKind(mimeType), mimeType).toBe("none");
    }
  });

  it("download as plain text, or as an opaque file for a vector image, never as a runnable type", () => {
    expect(dozoDownloadMimeType("text/x-python")).toBe("text/plain; charset=utf-8");
    expect(dozoDownloadMimeType("application/xml")).toBe("text/plain; charset=utf-8");
    expect(dozoDownloadMimeType("image/svg+xml")).toBe("application/octet-stream");
    expect(dozoDownloadMimeType("Image/SVG+XML; charset=utf-8")).toBe("application/octet-stream");
    expect(dozoDownloadMimeType("text/calendar")).toBe("text/calendar");
    expect(dozoDownloadMimeType("text/html")).toBe("text/html");
  });
});

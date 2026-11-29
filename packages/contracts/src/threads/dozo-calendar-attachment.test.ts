import { describe, expect, it } from "vitest";
import {
  ATTACHMENT_ALLOWED_MIME_TYPES,
  artifactPreviewKind,
  isAllowedAttachmentMimeType,
} from "./attachments.js";

describe("calendar attachments", () => {
  it("allows text/calendar as a file", () => {
    expect(isAllowedAttachmentMimeType("text/calendar")).toBe(true);
    expect(ATTACHMENT_ALLOWED_MIME_TYPES).toContain("text/calendar");
  });

  it("never previews a calendar as text: it opens in the calendar flow", () => {
    expect(artifactPreviewKind("text/calendar")).toBe("none");
    expect(artifactPreviewKind("text/calendar; charset=utf-8")).toBe("none");
    expect(artifactPreviewKind("text/plain")).toBe("text");
  });
});

import { describe, expect, it } from "vitest";
import {
  artifactTypeLabel,
  attachmentExtensionForMimeType,
  inferAttachmentMimeType,
} from "./messages/attachments.js";

describe("the .ics extension", () => {
  it("is a calendar whatever type the sender reported", () => {
    expect(inferAttachmentMimeType("Hotel.ics")).toBe("text/calendar");
    expect(inferAttachmentMimeType("Hotel.ICS", "application/octet-stream")).toBe("text/calendar");
    expect(inferAttachmentMimeType("Hotel.ics", "text/calendar")).toBe("text/calendar");
    expect(attachmentExtensionForMimeType("text/calendar")).toBe(".ics");
    expect(artifactTypeLabel("text/calendar")).toBe("ICS");
  });
});

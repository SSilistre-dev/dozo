import { expect, it } from "vitest";
import { attachmentPickerAccept } from "./attachment-picker-accept.js";

it("offers calendar files in the desktop file picker", () => {
  const accept = attachmentPickerAccept("Mozilla/5.0 (X11; Linux x86_64) Chrome/140");
  expect(accept).toContain("text/calendar");
  expect(accept).toContain(".ics");
});

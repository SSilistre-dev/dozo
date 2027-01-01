import { expect, it } from "vitest";
import { artifactShareFileName } from "./artifacts/artifact-file";
import { dozoShareOptions } from "./dozo-calendar-share";

it("names the calendar and contact types, and shares added text as plain text", () => {
  expect(dozoShareOptions("text/calendar")).toEqual({ UTI: "public.calendar-event" });
  expect(dozoShareOptions("text/calendar; charset=utf-8")).toEqual({
    UTI: "public.calendar-event",
  });
  expect(dozoShareOptions("text/vcard")).toEqual({ UTI: "public.vcard" });
  expect(dozoShareOptions("text/x-python")).toEqual({ mimeType: "text/plain" });
  expect(dozoShareOptions("application/xml")).toEqual({ mimeType: "text/plain" });
  expect(dozoShareOptions("image/svg+xml")).toEqual({ mimeType: "application/octet-stream" });
  expect(dozoShareOptions("application/pdf")).toEqual({});
});

it("does not reuse a misleading extension for an unrelated file type", () => {
  expect(artifactShareFileName("invoice.svg", "text/plain")).toBe("invoice.svg.txt");
  expect(artifactShareFileName("note.py", "application/pdf")).toBe("note.py.pdf");
});

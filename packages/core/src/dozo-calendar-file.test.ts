import { describe, expect, it } from "vitest";
import {
  CALENDAR_MAX_BYTES,
  formatCalendarSummary,
  parseCalendarSummary,
  stripBidiControls,
  validateCalendarContent,
} from "./dozo-calendar-file.js";
import { AttachmentValidationError, attachmentStoredName } from "./messages/attachments.js";

const bytes = (text: string) => new TextEncoder().encode(text);
const ics = (...lines: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...lines, "END:VCALENDAR", ""].join("\r\n");
const event = (...lines: string[]) => ics("BEGIN:VEVENT", ...lines, "END:VEVENT");

describe("validateCalendarContent", () => {
  it("accepts a calendar, with a byte order mark or leading blank lines", () => {
    const text = event("SUMMARY:Hotel", "DTSTART:20261201T140000Z");
    expect(() => validateCalendarContent("text/calendar", bytes(text))).not.toThrow();
    expect(() => validateCalendarContent("text/calendar", bytes(`﻿\r\n${text}`))).not.toThrow();
    expect(() =>
      validateCalendarContent("text/calendar", bytes(text.replace(/\r\n/g, "\n"))),
    ).not.toThrow();
  });

  it("leaves other types alone", () => {
    expect(() => validateCalendarContent("text/plain", bytes("<html>"))).not.toThrow();
  });

  it.each([
    ["HTML", "<!doctype html><script>alert(1)</script>"],
    ["HTML after the header", `<html>\r\n${event("SUMMARY:x")}`],
    ["plain text", "hello"],
    ["no closing line", "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"],
    ["a different component", "BEGIN:VCARD\r\nEND:VCARD\r\n"],
    ["a NUL byte", `${event("SUMMARY:a\u0000b")}`],
    ["an escape control", `${event("SUMMARY:a\u001bb")}`],
    ["empty", ""],
  ])("refuses %s", (_label, text) => {
    expect(() => validateCalendarContent("text/calendar", bytes(text))).toThrow(
      AttachmentValidationError,
    );
  });

  it("refuses binary and invalid UTF-8", () => {
    const binary = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe]);
    expect(() => validateCalendarContent("text/calendar", binary)).toThrow(
      AttachmentValidationError,
    );
    const bad = new Uint8Array([
      ...bytes("BEGIN:VCALENDAR\r\nSUMMARY:"),
      0xc3,
      0x28,
      ...bytes("\r\nEND:VCALENDAR\r\n"),
    ]);
    expect(() => validateCalendarContent("text/calendar", bad)).toThrow(AttachmentValidationError);
  });

  it("refuses a file over the calendar limit", () => {
    const big = event(`DESCRIPTION:${"a".repeat(CALENDAR_MAX_BYTES)}`);
    expect(() => validateCalendarContent("text/calendar", bytes(big))).toThrow(
      AttachmentValidationError,
    );
  });
});

describe("parseCalendarSummary", () => {
  it("reads the first event's title and a UTC start", () => {
    expect(parseCalendarSummary(event("SUMMARY:Hotel Aurora", "DTSTART:20261201T140000Z"))).toEqual(
      { title: "Hotel Aurora", start: { date: "2026-12-01", time: "14:00", utc: true } },
    );
  });

  it("keeps the time zone of a TZID start and drops one it cannot name", () => {
    expect(
      parseCalendarSummary(event("SUMMARY:A", "DTSTART;TZID=Europe/Istanbul:20261201T140000"))
        ?.start,
    ).toEqual({ date: "2026-12-01", time: "14:00", timeZone: "Europe/Istanbul", utc: false });
    expect(
      parseCalendarSummary(
        event("SUMMARY:A", 'DTSTART;TZID="Eastern Standard Time":20261201T140000'),
      )?.start,
    ).toEqual({ date: "2026-12-01", time: "14:00", utc: false });
  });

  it("reads an all-day start", () => {
    expect(parseCalendarSummary(event("DTSTART;VALUE=DATE:20261201"))?.start).toEqual({
      date: "2026-12-01",
      utc: false,
    });
  });

  it("unfolds lines and unescapes text", () => {
    const text = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:Dinner\\, with\\; Ana \\\\ and",
      "  Bob\\nlate",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");
    expect(parseCalendarSummary(text)?.title).toBe("Dinner, with; Ana \\ and Bob late");
  });

  it("unfolds a line split inside a multibyte character's neighbours", () => {
    const text =
      "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Çay\r\n ü bahçesi\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    expect(parseCalendarSummary(text)?.title).toBe("Çayü bahçesi");
  });

  it("ignores properties of nested components and of later events", () => {
    const text = event(
      "BEGIN:VALARM",
      "SUMMARY:Alarm",
      "END:VALARM",
      "SUMMARY:Real",
      "DTSTART:20261201",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "SUMMARY:Second",
    );
    expect(parseCalendarSummary(text)?.title).toBe("Real");
  });

  it("ignores a calendar-level SUMMARY outside an event", () => {
    expect(parseCalendarSummary(ics("SUMMARY:Outside"))).toBeNull();
  });

  it.each([
    "20261301T100000Z",
    "20260230T100000",
    "2026120",
    "20261201T250000",
    "20261201T1000",
    "garbage",
    "",
  ])("gives no start for the bad date %j", (value) => {
    expect(parseCalendarSummary(event("SUMMARY:A", `DTSTART:${value}`))).toEqual({ title: "A" });
  });

  it("bounds a very long title and a very long line", () => {
    const title = parseCalendarSummary(event(`SUMMARY:${"x".repeat(100_000)}`))?.title ?? "";
    expect(title.length).toBeLessThanOrEqual(121);
    const lines = event("SUMMARY:A", ...Array.from({ length: 200 }, () => ` ${"y".repeat(5000)}`));
    expect(parseCalendarSummary(lines)?.title?.length).toBeLessThanOrEqual(121);
  });

  it("strips control characters and collapses spaces in a title", () => {
    expect(parseCalendarSummary(event("SUMMARY:  a\u0007b \t c  "))?.title).toBe("ab c");
  });

  it("returns null when there is nothing to show", () => {
    expect(parseCalendarSummary(event("UID:1"))).toBeNull();
    expect(parseCalendarSummary("not a calendar")).toBeNull();
  });
});

describe("formatCalendarSummary", () => {
  it("joins title and date with its zone, in a fixed viewer zone for UTC starts", () => {
    const summary = parseCalendarSummary(event("SUMMARY:Hotel", "DTSTART:20261201T140000Z"))!;
    const line = formatCalendarSummary(summary, "en", "UTC");
    expect(line).toContain("Hotel");
    expect(line).toContain("Dec 1, 2026");
    expect(line).toContain("2:00");
    expect(line).toContain("UTC");
  });

  it("shows a TZID start as written with its zone name", () => {
    const summary = parseCalendarSummary(
      event("SUMMARY:Hotel", "DTSTART;TZID=Europe/Istanbul:20261201T140000"),
    )!;
    const line = formatCalendarSummary(summary, "en", "America/Los_Angeles");
    expect(line).toContain("2:00");
    expect(line).toMatch(/GMT\+3|TRT/);
  });

  it("shows an all-day start without a time", () => {
    const summary = parseCalendarSummary(event("SUMMARY:Trip", "DTSTART;VALUE=DATE:20261201"))!;
    expect(formatCalendarSummary(summary, "en", "Asia/Tokyo")).toBe("Trip · Dec 1, 2026");
  });

  it("shows only what exists", () => {
    expect(formatCalendarSummary({ title: "Only" }, "en")).toBe("Only");
    expect(formatCalendarSummary({}, "en")).toBe("");
  });
});

describe("attachmentStoredName", () => {
  it("gives a calendar the .ics extension that opens it in a calendar app, once", () => {
    expect(attachmentStoredName("Hotel", "text/calendar")).toBe("Hotel.ics");
    expect(attachmentStoredName("Hotel.ICS", "text/calendar")).toBe("Hotel.ICS");
    expect(attachmentStoredName("booking.txt", "text/calendar")).toBe("booking.txt.ics");
    expect(attachmentStoredName("notes", "text/plain")).toBe("notes");
  });
});

describe("bidirectional controls", () => {
  const trick = "Hotel \u202Egnp.ics\u202C \u2066x\u2069\u200F\u061C";
  it("are stripped from a title", () => {
    expect(parseCalendarSummary(event(`SUMMARY:${trick}`))?.title).toBe("Hotel gnp.ics x");
  });

  it("are stripped from a name, and from a calendar's stored name", () => {
    expect(stripBidiControls(trick)).toBe("Hotel gnp.ics x");
    expect(attachmentStoredName("Re\u202Eservation", "text/calendar")).toBe("Reservation.ics");
  });
});

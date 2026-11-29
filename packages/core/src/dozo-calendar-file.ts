import { stripBidiControls } from "@rakazo/contracts";
import { AttachmentValidationError } from "./messages/attachments.js";
import { sliceWellFormed } from "./primitives/utf8.js";

export const CALENDAR_MIME_TYPE = "text/calendar";
/** A calendar file is text; a megabyte holds thousands of events. */
export const CALENDAR_MAX_BYTES = 1024 * 1024;

export { stripBidiControls };

const TITLE_MAX_CHARS = 120;
/** Longer lines are cut while unfolding, so one folded run cannot grow without bound. */
const LINE_MAX_CHARS = 4096;

/** C0 other than tab, newline and carriage return, DEL and C1. */
export function isControlCode(code: number): boolean {
  return (code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 0x7f && code <= 0x9f);
}

export function hasControlCharacter(text: string): boolean {
  for (const char of text) if (isControlCode(char.codePointAt(0) ?? 0)) return true;
  return false;
}

export function isCalendarMimeType(mimeType: string): boolean {
  return mimeType.split(";")[0]?.trim().toLowerCase() === CALENDAR_MIME_TYPE;
}

/** Content lines with RFC 5545 folding undone (a line that starts with a space or tab continues). */
function unfoldedLines(text: string): string[] {
  const lines: string[] = [];
  for (const raw of text.split(/\r\n|\n|\r/)) {
    if ((raw.startsWith(" ") || raw.startsWith("\t")) && lines.length > 0) {
      const last = lines.length - 1;
      if (lines[last]!.length < LINE_MAX_CHARS) lines[last] += raw.slice(1);
    } else {
      lines.push(raw);
    }
  }
  return lines.map((line) => line.slice(0, LINE_MAX_CHARS));
}

/**
 * Refuses a calendar attachment that is not a calendar: over the size limit, not UTF-8 text,
 * carrying control characters, or not wrapped in BEGIN:VCALENDAR / END:VCALENDAR. HTML and binary
 * files renamed to .ics fail here. Other types pass untouched.
 */
export function validateCalendarContent(mimeType: string, bytes: Uint8Array): void {
  if (!isCalendarMimeType(mimeType)) return;
  if (bytes.byteLength > CALENDAR_MAX_BYTES) {
    throw new AttachmentValidationError("Calendar file exceeds the 1 MiB limit");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new AttachmentValidationError("Calendar file is not valid text");
  }
  const notCalendar = new AttachmentValidationError("File is not a calendar");
  if (hasControlCharacter(text)) throw notCalendar;
  const lines = unfoldedLines(text);
  const first = lines.find((line) => line.trim() !== "");
  if (first?.trim().toUpperCase() !== "BEGIN:VCALENDAR") throw notCalendar;
  if (!lines.some((line) => line.trim().toUpperCase() === "END:VCALENDAR")) throw notCalendar;
}

export type CalendarStart = {
  /** Calendar date, YYYY-MM-DD. */
  date: string;
  /** Wall-clock time, HH:MM; absent for an all-day event. */
  time?: string;
  /** IANA zone the time is written in; absent for a floating time or a name this runtime lacks. */
  timeZone?: string;
  /** The time is UTC (a trailing Z). */
  utc: boolean;
};

export type CalendarEventSummary = { title?: string; start?: CalendarStart };

/** Splits at the first character outside double quotes. */
function splitOutsideQuotes(value: string, separator: string, limit = Infinity): string[] {
  const parts: string[] = [];
  let quoted = false;
  let from = 0;
  for (let index = 0; index < value.length && parts.length < limit - 1; index += 1) {
    const char = value[index];
    if (char === '"') quoted = !quoted;
    else if (char === separator && !quoted) {
      parts.push(value.slice(from, index));
      from = index + 1;
    }
  }
  parts.push(value.slice(from));
  return parts;
}

function unescapeText(value: string): string {
  return value.replace(/\\([nN,;\\])/g, (_match, char: string) =>
    char === "n" || char === "N" ? " " : char,
  );
}

function cleanTitle(value: string): string {
  const spaced = Array.from(stripBidiControls(unescapeText(value)))
    .filter((char) => !isControlCode(char.codePointAt(0) ?? 0))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  return spaced.length > TITLE_MAX_CHARS ? `${sliceWellFormed(spaced, TITLE_MAX_CHARS)}…` : spaced;
}

function knownTimeZone(name: string): string | undefined {
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return name;
  } catch {
    return undefined;
  }
}

function parseStart(value: string, params: Map<string, string>): CalendarStart | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/i.exec(value.trim());
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const calendarDay = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarDay.getUTCFullYear() !== year ||
    calendarDay.getUTCMonth() !== month - 1 ||
    calendarDay.getUTCDate() !== day
  ) {
    return undefined;
  }
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  if (match[4] === undefined) return { date, utc: false };
  const [hour, minute, second] = [Number(match[4]), Number(match[5]), Number(match[6])];
  if (hour > 23 || minute > 59 || second > 60) return undefined;
  const time = `${match[4]}:${match[5]}`;
  if (match[7]) return { date, time, utc: true };
  const tzid = params.get("TZID");
  const timeZone = tzid ? knownTimeZone(tzid) : undefined;
  return { date, time, ...(timeZone ? { timeZone } : {}), utc: false };
}

/**
 * The first event's SUMMARY and DTSTART, read as untrusted text: nothing here is run, every
 * line is bounded, and a part it cannot read is left out. Null when neither is found.
 */
export function parseCalendarSummary(text: string): CalendarEventSummary | null {
  const summary: CalendarEventSummary = {};
  const stack: string[] = [];
  let seenEvent = false;
  for (const line of unfoldedLines(text)) {
    const colon = splitOutsideQuotes(line, ":", 2);
    if (colon.length < 2) continue;
    const [head = "", value = ""] = colon;
    const [rawName = "", ...rawParams] = splitOutsideQuotes(head, ";");
    const name = rawName.trim().toUpperCase();
    if (name === "BEGIN") {
      stack.push(value.trim().toUpperCase());
      if (stack.at(-1) === "VEVENT") seenEvent = true;
      continue;
    }
    if (name === "END") {
      if (stack.pop() === "VEVENT") break;
      continue;
    }
    if (stack.at(-1) !== "VEVENT" || !seenEvent) continue;
    if (name === "SUMMARY" && summary.title === undefined) {
      const title = cleanTitle(value);
      if (title) summary.title = title;
    } else if (name === "DTSTART" && summary.start === undefined) {
      const params = new Map<string, string>();
      for (const param of rawParams) {
        const [key = "", paramValue = ""] = splitOutsideQuotes(param, "=", 2);
        params.set(key.trim().toUpperCase(), paramValue.trim().replace(/^"(.*)"$/, "$1"));
      }
      const start = parseStart(value, params);
      if (start) summary.start = start;
    }
  }
  return summary.title === undefined && summary.start === undefined ? null : summary;
}

function formatStart(start: CalendarStart, locale: string, viewerTimeZone?: string): string {
  const [year, month, day] = start.date.split("-").map(Number) as [number, number, number];
  const [hour, minute] = start.time
    ? (start.time.split(":").map(Number) as [number, number])
    : [0, 0];
  const wall = new Date(Date.UTC(year, month - 1, day, hour, minute));
  try {
    if (!start.time) {
      return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(wall);
    }
    // dateStyle and timeStyle cannot be combined with a zone name, so a UTC start spells its parts.
    const options = {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    } as const;
    // A UTC start is the same moment everywhere, so it shows in the viewer's zone. Any other
    // start shows as written, with the zone it was written in when it names one.
    if (start.utc) {
      return new Intl.DateTimeFormat(locale, { ...options, timeZone: viewerTimeZone }).format(wall);
    }
    const dateAndTime = new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    }).format(wall);
    if (!start.timeZone) return dateAndTime;
    const zoneName = new Intl.DateTimeFormat(locale, {
      timeZone: start.timeZone,
      timeZoneName: "short",
    })
      .formatToParts(wall)
      .find((part) => part.type === "timeZoneName")?.value;
    return zoneName ? `${dateAndTime} ${zoneName}` : dateAndTime;
  } catch {
    return start.time ? `${start.date} ${start.time}${start.utc ? " UTC" : ""}` : start.date;
  }
}

/** One line for a chat card: "Hotel Aurora · Dec 1, 2026, 2:00 PM GMT+3"; empty when nothing is known. */
export function formatCalendarSummary(
  summary: CalendarEventSummary,
  locale: string,
  viewerTimeZone?: string,
): string {
  const when = summary.start ? formatStart(summary.start, locale, viewerTimeZone) : "";
  return [summary.title, when].filter(Boolean).join(" · ");
}

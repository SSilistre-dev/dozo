import { isCalendarMimeType } from "@rakazo/core";

/**
 * What the share sheet needs to offer a calendar file as an event: iOS names its own calendar
 * type, which puts "Add to Calendar" in the sheet; Android picks the app from the MIME type.
 */
export function calendarShareOptions(mimeType: string): { UTI?: string } {
  return isCalendarMimeType(mimeType) ? { UTI: "public.calendar-event" } : {};
}

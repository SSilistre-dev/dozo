import { dozoFileCheck } from "@rakazo/contracts";
import { isCalendarMimeType } from "@rakazo/core";

/**
 * What the share sheet needs to hand a file over. iOS names its own calendar and contact types,
 * which puts "Add to Calendar" or "Add to Contacts" in the sheet; Android picks the app from the
 * MIME type. Added text, whatever its language, shares as plain text.
 */
export function dozoShareOptions(mimeType: string): { mimeType?: string; UTI?: string } {
  if (isCalendarMimeType(mimeType)) return { UTI: "public.calendar-event" };
  if (mimeType === "text/vcard") return { UTI: "public.vcard" };
  // A vector image can carry script: other apps get an opaque file, as a web download does.
  if (mimeType === "image/svg+xml") return { mimeType: "application/octet-stream" };
  const check = dozoFileCheck(mimeType);
  return check === "text" || check === "xml" ? { mimeType: "text/plain" } : {};
}

/** What the phone protocol's calendar, contacts, location and reminders answers share. */

import { withoutLinks } from "@rakazo/contracts";
import { z } from "zod";

export const FIELD_MAX = 200;
export const CALENDAR_NAME_MAX = 100;

export const base = {
  botId: z.string().min(1).max(256),
  runId: z.string().min(1).max(256).optional(),
};

export const instant = z
  .string()
  .max(64)
  .refine((value) => !Number.isNaN(Date.parse(value)));

/**
 * A text field without its links (the one filter the phone uses too, @rakazo/contracts), cut to
 * its limit; what the phone sent is cut first, so a long field costs no more to filter.
 */
export function text(field: string | undefined, max: number): string | undefined {
  return field ? withoutLinks(field.slice(0, 10 * max))?.slice(0, max) : undefined;
}

export const createdIn = (key: "calendar" | "list") =>
  z.object({ created: z.literal(true), [key]: z.string() });

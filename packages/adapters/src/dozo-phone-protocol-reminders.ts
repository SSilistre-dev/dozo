/** The phone protocol's reminders: reading them and creating one. */

import type { PhoneReminderWrite } from "@rakazo/contracts";
import { checkPhoneReminder, PHONE_WRITE_LIMITS } from "@rakazo/contracts";
import { z } from "zod";
import { base, createdIn, FIELD_MAX, instant, text } from "./dozo-phone-protocol-common.js";

/** How much of the phone's reminders one read may ask for and bring back. */
export const PHONE_REMINDERS_MAX = 50;
export const PHONE_LIST_NAME_MAX = PHONE_WRITE_LIMITS.list;

/**
 * Reads the reminders on the user's phone: of one list when `list` is given, due in [from, to)
 * when `due` is, done ones too only with `includeDone`; sorted by due, undated last, the first
 * `limit`. The phone answers one value (PhoneRemindersValue) and done, or one of
 * PHONE_REMINDERS_ERRORS. iOS only: an Android phone never declares it.
 */
export const phoneRemindersReadRequest = z.object({
  ...base,
  method: z.literal("phoneRemindersRead"),
  list: z.string().max(PHONE_LIST_NAME_MAX).optional(),
  due: z.object({ from: z.string().min(1).max(64), to: z.string().min(1).max(64) }).optional(),
  includeDone: z.boolean(),
  limit: z.number().int().min(1).max(PHONE_REMINDERS_MAX),
});
export type PhoneRemindersReadRequest = z.infer<typeof phoneRemindersReadRequest>;

export const PHONE_REMINDERS_ERRORS = [
  "reminders-off",
  "reminders-permission",
  "reminders-unavailable",
] as const;

export interface PhoneReminder {
  title: string;
  due?: string;
  done: boolean;
  list?: string;
}
export interface PhoneRemindersValue {
  reminders: PhoneReminder[];
  truncated: boolean;
}

const reminder = z.object({
  title: z.string(),
  due: instant.optional(),
  done: z.boolean(),
  list: z.string().optional(),
});
const reminders = z.object({ reminders: z.array(z.unknown()), truncated: z.boolean() });

/**
 * The phone's reminders answer as the server passes it on: each well-formed reminder's title and
 * list without links and cut to their limits, its due time and whether it is done; notes, links,
 * ids, places, priorities and alarms never pass. Sorted by due, undated last, at most
 * PHONE_REMINDERS_MAX. Null when it is not an answer at all.
 */
export function phoneRemindersValue(answer: unknown): PhoneRemindersValue | null {
  const parsed = reminders.safeParse(answer);
  if (!parsed.success) return null;
  const kept = parsed.data.reminders.flatMap((entry) => {
    const read = reminder.safeParse(entry);
    if (!read.success) return [];
    const { due, done } = read.data;
    const list = text(read.data.list, PHONE_LIST_NAME_MAX);
    return [
      {
        title: text(read.data.title, FIELD_MAX) ?? "",
        ...(due ? { due } : {}),
        done,
        ...(list ? { list } : {}),
      },
    ];
  });
  const at = (item: PhoneReminder) => (item.due ? Date.parse(item.due) : Number.POSITIVE_INFINITY);
  kept.sort((a, b) => at(a) - at(b));
  return {
    reminders: kept.slice(0, PHONE_REMINDERS_MAX),
    truncated: parsed.data.truncated || kept.length > PHONE_REMINDERS_MAX,
  };
}

/** The longest due range one reminders read may ask for. */
export const PHONE_REMINDERS_MAX_DAYS = PHONE_WRITE_LIMITS.eventDays;

/**
 * Creates one reminder, in the list of that name (one that does not exist is the error
 * `reminders-write-list`, nothing written) or the default list when none is named; it
 * never changes or deletes one. The reminder is what `checkPhoneReminder` (@rakazo/contracts)
 * accepts. The phone answers PhoneReminderCreateValue (the list it went to) or one of
 * PHONE_REMINDER_CREATE_ERRORS. iOS only.
 */
export const phoneReminderCreateRequest = z.strictObject({
  ...base,
  method: z.literal("phoneReminderCreate"),
  reminder: z.custom<PhoneReminderWrite>((value) => "value" in checkPhoneReminder(value)),
});
export type PhoneReminderCreateRequest = z.infer<typeof phoneReminderCreateRequest>;

export const PHONE_REMINDER_CREATE_ERRORS = [
  "reminders-write-off",
  "reminders-write-permission",
  "reminders-write-unavailable",
  "reminders-write-invalid",
  "reminders-write-list",
] as const;

/**
 * The phone's answer to a reminder write: created, and the list's name, nothing else. A phone that
 * could not name the list it chose answers none: the model is told the default list.
 */
export function phoneReminderCreateValue(answer: unknown): { created: true; list: string } | null {
  const parsed = createdIn("list").safeParse(answer);
  if (!parsed.success) return null;
  const list = text(parsed.data.list as string, PHONE_LIST_NAME_MAX);
  return { created: true, list: list ?? "default list" };
}

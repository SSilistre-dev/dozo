import { approximateLocation, isoWithOffset, oneLineText } from "@rakazo/contracts";
import { z } from "zod";
import type { PhoneReadPlan } from "./dozo-phone-plan.js";
import { base, instant, text } from "./dozo-phone-protocol-common.js";

export type {
  PhoneCalendarCreateRequest,
  PhoneCalendarReadRequest,
} from "./dozo-phone-protocol-calendar.js";
export {
  PHONE_CALENDAR_MAX_DAYS,
  PHONE_CALENDAR_MAX_EVENTS,
  PHONE_CALENDAR_QUERY_MAX,
  phoneCalendarCreateRequest,
  phoneCalendarCreateValue,
  phoneCalendarReadRequest,
  phoneCalendarValue,
} from "./dozo-phone-protocol-calendar.js";
export type {
  PhoneReminderCreateRequest,
  PhoneRemindersReadRequest,
} from "./dozo-phone-protocol-reminders.js";
export {
  PHONE_LIST_NAME_MAX,
  PHONE_REMINDERS_MAX,
  PHONE_REMINDERS_MAX_DAYS,
  phoneReminderCreateRequest,
  phoneReminderCreateValue,
  phoneRemindersReadRequest,
  phoneRemindersValue,
} from "./dozo-phone-protocol-reminders.js";

/** The platforms a phone pairs as. Anything else that pairs is a computer. */
export const PHONE_PLATFORMS = ["ios", "android"] as const;

export function isPhonePlatform(platform: string): boolean {
  return (PHONE_PLATFORMS as readonly string[]).includes(platform);
}

const phoneMethods = {
  phoneCalendarRead: true,
  phoneCalendarCreate: true,
  phoneContactsSearch: true,
  phoneLocation: true,
  phoneRemindersRead: true,
  phoneReminderCreate: true,
} satisfies Record<PhoneReadPlan["request"]["method"], true>;

/** Only phone tools may route to a phone, always with the approved device id. */
export function isPhoneMethod(method: string): boolean {
  return Object.hasOwn(phoneMethods, method);
}

/** How much one contacts search may bring back. */
export const PHONE_CONTACTS_MAX = 10;
export const PHONE_CONTACT_VALUES_MAX = 3;
export const PHONE_CONTACTS_QUERY_MAX = 100;
const CONTACT_TEXT_MAX = 100;
export const PHONE_CONTACT_FIELDS = ["phone", "email"] as const;
export type PhoneContactField = (typeof PHONE_CONTACT_FIELDS)[number];

/**
 * Looks one person up by a part of their name in the phone's contacts and answers their phone
 * numbers or email addresses (PhoneContactsValue), or one of PHONE_CONTACTS_ERRORS.
 */
export const phoneContactsSearchRequest = z.object({
  ...base,
  method: z.literal("phoneContactsSearch"),
  query: z.string().min(2).max(PHONE_CONTACTS_QUERY_MAX),
  field: z.enum(PHONE_CONTACT_FIELDS),
  limit: z.number().int().min(1).max(PHONE_CONTACTS_MAX),
});
export type PhoneContactsSearchRequest = z.infer<typeof phoneContactsSearchRequest>;

export const PHONE_CONTACTS_ERRORS = [
  "contacts-off",
  "contacts-permission",
  "contacts-unavailable",
  "contacts-query",
] as const;

export interface PhoneContact {
  name: string;
  values: string[];
}
export interface PhoneContactsValue {
  contacts: PhoneContact[];
  truncated: boolean;
}

/**
 * A query as the phone matches it and the card shows it (one line, `oneLineText`), or undefined
 * when it could list contacts instead of finding one: fewer than two letters or digits (`*`, `%%`,
 * `..` and spaces have none), or longer than PHONE_CONTACTS_QUERY_MAX.
 */
export function phoneContactsQuery(query: unknown): string | undefined {
  if (typeof query !== "string") return undefined;
  const text = oneLineText(query);
  const meaningful = text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  return meaningful >= 2 && text.length <= PHONE_CONTACTS_QUERY_MAX ? text : undefined;
}

/** A phone number (digits with the usual separators, an extension or pauses) or an email address. */
const CONTACT_VALUE: Record<PhoneContactField, RegExp> = {
  phone: /^(?=(?:\D*\d){3})[+\d\s().\-/#*,;pwx]+$/i,
  email: /^[^\s@<>()[\]"',;:]+@[^\s@<>()[\]"',;:]+\.[^\s@<>()[\]"',;:]+$/,
};
const contact = z.object({ name: z.string(), values: z.array(z.unknown()) });
const contacts = z.object({ contacts: z.array(z.unknown()), truncated: z.boolean() });

/**
 * The phone's contacts answer as the server passes it on: each well-formed contact's name without
 * links and cut to its limit, and only values of the asked kind, at most PHONE_CONTACT_VALUES_MAX,
 * whatever else the phone sends (addresses, notes, ids, labels never pass). A contact left with
 * no value is dropped. At most PHONE_CONTACTS_MAX of them. Null when it is not an answer at all.
 */
export function phoneContactsValue(
  answer: unknown,
  field: PhoneContactField,
): PhoneContactsValue | null {
  const parsed = contacts.safeParse(answer);
  if (!parsed.success) return null;
  const kept = parsed.data.contacts.flatMap((entry) => {
    const read = contact.safeParse(entry);
    if (!read.success) return [];
    const values = read.data.values
      .flatMap((value) => (typeof value === "string" ? [value.trim()] : []))
      .filter((value) => value.length <= CONTACT_TEXT_MAX && CONTACT_VALUE[field].test(value))
      .slice(0, PHONE_CONTACT_VALUES_MAX);
    if (!values.length) return [];
    return [{ name: text(read.data.name, CONTACT_TEXT_MAX) ?? "", values }];
  });
  return {
    contacts: kept.slice(0, PHONE_CONTACTS_MAX),
    truncated: parsed.data.truncated || kept.length > PHONE_CONTACTS_MAX,
  };
}

export const PHONE_LOCATION_PRECISIONS = ["approximate", "precise"] as const;
export type PhoneLocationPrecision = (typeof PHONE_LOCATION_PRECISIONS)[number];

/** One reading of where the phone is (PhoneLocationValue), or one of PHONE_LOCATION_ERRORS. */
export const phoneLocationRequest = z.object({
  ...base,
  method: z.literal("phoneLocation"),
  precision: z.enum(PHONE_LOCATION_PRECISIONS),
});
export type PhoneLocationRequest = z.infer<typeof phoneLocationRequest>;

export const PHONE_LOCATION_ERRORS = [
  "location-off",
  "location-permission",
  "location-unavailable",
] as const;

export interface PhoneLocationValue {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  precise: boolean;
  at: string;
}

const location = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  accuracyMeters: z.number().finite().min(0),
  precise: z.boolean(),
  at: instant,
});

/**
 * The phone's location answer as the server passes it on. Its `at` is the phone's clock, passed
 * on as information only: how fresh a reading is, the server measures itself (`phoneRead`).
 * Full accuracy only when precise was asked for and the phone says it gave it; anything else is
 * rounded here again to about a kilometre (`approximateLocation`, as the phone rounds it), whatever
 * the phone sent. Null when it is not an answer at all.
 */
export function phoneLocationValue(
  answer: unknown,
  precision: PhoneLocationPrecision,
): PhoneLocationValue | null {
  const parsed = location.safeParse(answer);
  if (!parsed.success) return null;
  const { latitude, longitude, accuracyMeters, precise, at } = parsed.data;
  if (precision === "precise" && precise)
    return { latitude, longitude, accuracyMeters, precise, at };
  return {
    ...approximateLocation(latitude, longitude, accuracyMeters),
    precise: false,
    at,
  };
}

/** The time a model gave, trimmed, or undefined when it is not ISO 8601 with an offset. */
export function isoInstant(value: unknown): string | undefined {
  return isoWithOffset(typeof value === "string" ? value.trim() : value);
}

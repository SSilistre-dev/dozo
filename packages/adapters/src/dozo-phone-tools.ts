/** Each phone tool: what a call asks the phone, how its card shows it and what its answer keeps. */

import { containsSecret } from "@rakazo/core";
import {
  PHONE_CALENDAR_CREATE_TOOL,
  PHONE_CALENDAR_READ_TOOL,
  PHONE_CONTACTS_SEARCH_TOOL,
  PHONE_LOCATION_TOOL,
  PHONE_REMINDER_CREATE_TOOL,
  PHONE_REMINDERS_READ_TOOL,
} from "./dozo-phone.tool-definition.js";
import {
  calendarCreateInput,
  reminderCreateInput,
  remindersReadDetail,
  remindersReadInput,
} from "./dozo-phone-input.js";
import type { PhoneReadPlan, PhoneTool } from "./dozo-phone-plan.js";
import {
  CALENDAR_ASK,
  CONTACTS_ASK,
  CONTACTS_QUERY,
  EVENT_ASK,
  PHONE_ANSWER_MS,
  PHONE_CONTACTS_NOTE,
  PHONE_CONTACTS_SEARCHES_PER_RUN,
  PHONE_LOCATION_NOTE,
  PHONE_READ_NOTE,
  PHONE_REMINDERS_NOTE,
  REMINDER_ASK,
  REMINDERS_ASK,
  SECRET_ON_CARD,
  STALE,
  WRITES_PER_RUN,
} from "./dozo-phone-plan.js";
import type { PhoneContactField, PhoneLocationPrecision } from "./dozo-phone-protocol.js";
import {
  isoInstant,
  PHONE_CALENDAR_MAX_DAYS,
  PHONE_CALENDAR_MAX_EVENTS,
  PHONE_CALENDAR_QUERY_MAX,
  PHONE_CONTACT_FIELDS,
  PHONE_CONTACTS_MAX,
  PHONE_LOCATION_PRECISIONS,
  PHONE_REMINDERS_MAX,
  phoneCalendarCreateValue,
  phoneCalendarValue,
  phoneContactsQuery,
  phoneContactsValue,
  phoneLocationValue,
  phoneReminderCreateValue,
  phoneRemindersValue,
} from "./dozo-phone-protocol.js";

export const PHONE_TOOLS: Record<string, PhoneTool> = {
  [PHONE_CALENDAR_READ_TOOL]: {
    capability: "calendar",
    cannot: "The user's phone could not read its calendar.",
    setting: "Calendar",
    failed: "phone calendar read failed",
    ask: CALENDAR_ASK,
    plan(args) {
      const input = phoneInput(args);
      if ("error" in input) return input;
      const { from, to, query } = input;
      return {
        request: {
          method: "phoneCalendarRead",
          from,
          to,
          ...(query ? { query } : {}),
          limit: PHONE_CALENDAR_MAX_EVENTS,
        },
        card: { text: CALENDAR_ASK, detail: `${from} – ${to}${query ? `\n${query}` : ""}` },
        read(answer) {
          const value = phoneCalendarValue(answer);
          return value && { value, kept: { events: value.events.length, note: PHONE_READ_NOTE } };
        },
      };
    },
  },
  [PHONE_CONTACTS_SEARCH_TOOL]: {
    capability: "contacts",
    cannot: "The user's phone could not read its contacts.",
    setting: "Contacts",
    failed: "phone contacts search failed",
    ask: CONTACTS_ASK,
    perRun: {
      reads: PHONE_CONTACTS_SEARCHES_PER_RUN,
      refusal: `A run may search the user's contacts at most ${PHONE_CONTACTS_SEARCHES_PER_RUN} times. Ask the user instead.`,
    },
    errors: { "contacts-query": CONTACTS_QUERY },
    plan(args) {
      const query = phoneContactsQuery(args.query);
      if (!query) return { error: CONTACTS_QUERY };
      const field = args.field as PhoneContactField;
      if (!PHONE_CONTACT_FIELDS.includes(field))
        return { error: 'field must be "phone" or "email".' };
      return {
        request: { method: "phoneContactsSearch", query, field, limit: PHONE_CONTACTS_MAX },
        card: {
          text: CONTACTS_ASK,
          detail: `${query}\n${field === "phone" ? "Phone numbers" : "Email addresses"}`,
          detailFormat: "code",
        },
        read(answer) {
          const value = phoneContactsValue(answer, field);
          return (
            value && { value, kept: { contacts: value.contacts.length, note: PHONE_CONTACTS_NOTE } }
          );
        },
      };
    },
  },
  [PHONE_LOCATION_TOOL]: {
    capability: "location",
    cannot: "The user's phone could not read its location.",
    setting: "Location",
    failed: "phone location read failed",
    ask: "Let this bot see your phone's location?",
    plan(args) {
      const precision = (args.precision ?? "approximate") as PhoneLocationPrecision;
      if (!PHONE_LOCATION_PRECISIONS.includes(precision))
        return { error: 'precision must be "approximate" or "precise".' };
      return {
        request: { method: "phoneLocation", precision },
        card: { text: `Let this bot see your phone's ${precision} location?` },
        // Where the person is, approximate or precise: the owner allows each reading.
        everyCallAsks: true,
        read(answer, answeredInMs) {
          const value = phoneLocationValue(answer, precision);
          if (!value) return null;
          // Fresh by the server's clock: the phone takes a new fix for each request, so a reading
          // is as old as the wait for it. The phone's own `at` may be off by hours.
          if (answeredInMs > PHONE_ANSWER_MS) return { error: STALE };
          return { value, kept: { read: true, note: PHONE_LOCATION_NOTE } };
        },
      };
    },
  },
  [PHONE_REMINDERS_READ_TOOL]: {
    capability: "reminders",
    cannot: "The user's phone could not read its reminders.",
    setting: "Reminders",
    failed: "phone reminders read failed",
    ask: REMINDERS_ASK,
    plan(args) {
      const input = remindersReadInput(args);
      if ("error" in input) return input;
      const detail = remindersReadDetail(input);
      return {
        request: { method: "phoneRemindersRead", ...input, limit: PHONE_REMINDERS_MAX },
        card: { text: REMINDERS_ASK, ...(detail ? { detail, detailFormat: "code" } : {}) },
        read(answer) {
          const value = phoneRemindersValue(answer);
          return (
            value && {
              value,
              kept: { reminders: value.reminders.length, note: PHONE_REMINDERS_NOTE },
            }
          );
        },
      };
    },
  },
  [PHONE_CALENDAR_CREATE_TOOL]: {
    capability: "calendar-write",
    cannot: "The user's phone could not add the event.",
    write: true,
    setting: "Add to calendar",
    failed: "phone calendar write failed",
    ask: EVENT_ASK,
    perRun: WRITES_PER_RUN,
    errors: {
      "calendar-write-invalid":
        "The user's phone could not add the event as given; check its fields.",
    },
    plan(args) {
      const input = calendarCreateInput(args);
      if ("error" in input) return input;
      return {
        request: { method: "phoneCalendarCreate", event: input.item },
        card: { text: EVENT_ASK, detail: input.lines.join("\n"), detailFormat: "code" },
        everyCallAsks: true,
        read(answer) {
          const value = phoneCalendarCreateValue(answer);
          return value && { value, kept: { created: true } };
        },
      };
    },
  },
  [PHONE_REMINDER_CREATE_TOOL]: {
    capability: "reminders-write",
    cannot: "The user's phone could not add the reminder.",
    write: true,
    setting: "Add reminders",
    failed: "phone reminder write failed",
    ask: REMINDER_ASK,
    perRun: WRITES_PER_RUN,
    errors: {
      "reminders-write-invalid":
        "The user's phone could not add the reminder as given; check its fields.",
      "reminders-write-list":
        "The phone has no reminders list with that name; ask the user which list to use.",
    },
    plan(args) {
      const input = reminderCreateInput(args);
      if ("error" in input) return input;
      return {
        request: { method: "phoneReminderCreate", reminder: input.item },
        card: { text: REMINDER_ASK, detail: input.lines.join("\n"), detailFormat: "code" },
        everyCallAsks: true,
        read(answer) {
          const value = phoneReminderCreateValue(answer);
          return value && { value, kept: { created: true } };
        },
      };
    },
  },
};

/**
 * A call's plan, as its card will show it: a write whose card would not show it whole (it holds
 * one of the bot's secrets, which every card hides) is refused instead, as a lasting write's card
 * is (dozo-lasting-write-card.ts). The limits keep the longest write well within the card's
 * detail (approvalDetailLength), so a secret is the one thing that could cut it.
 */
export function planCall(
  tool: PhoneTool,
  args: Record<string, unknown>,
  secrets: readonly string[],
): PhoneReadPlan | { error: string } {
  const plan = tool.plan(args);
  if ("error" in plan || !tool.write) return plan;
  if (containsSecret(plan.request, [...secrets])) return { error: SECRET_ON_CARD };
  return plan;
}

export function isPhoneTool(name: string): boolean {
  return Object.hasOwn(PHONE_TOOLS, name);
}

const DAY_MS = 24 * 60 * 60 * 1000;

type PhoneInput = { from: string; to: string; query?: string };

/** The range and query of a calendar call, or why they cannot be read. */
export function phoneInput(args: Record<string, unknown>): PhoneInput | { error: string } {
  const from = isoInstant(args.from);
  const to = isoInstant(args.to);
  if (!from || !to)
    return {
      error:
        "from and to must be ISO 8601 times with an offset, such as 2026-03-02T09:00:00+01:00.",
    };
  const span = Date.parse(to) - Date.parse(from);
  if (span <= 0) return { error: "to must be after from." };
  if (span > PHONE_CALENDAR_MAX_DAYS * DAY_MS)
    return { error: `The range can be at most ${PHONE_CALENDAR_MAX_DAYS} days; read it in parts.` };
  if (args.query !== undefined && typeof args.query !== "string")
    return { error: "query must be text." };
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (query.length > PHONE_CALENDAR_QUERY_MAX)
    return { error: `query can be at most ${PHONE_CALENDAR_QUERY_MAX} characters.` };
  return { from, to, ...(query ? { query } : {}) };
}

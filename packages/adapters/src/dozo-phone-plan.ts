/** What the phone tools say, what each call is prepared into, and what a tool is. */

import type { DeviceCapability } from "./dozo-device-capabilities.js";
import { PHONE_WRITE_TOOL_NAMES } from "./dozo-phone.tool-definition.js";
import type {
  PhoneCalendarCreateRequest,
  PhoneCalendarReadRequest,
  PhoneContactsSearchRequest,
  PhoneLocationRequest,
  PhoneReminderCreateRequest,
  PhoneRemindersReadRequest,
} from "./dozo-phone-protocol.js";

/** How long the phone has to answer: the device default (ten minutes) is far too long here. */
export const PHONE_ANSWER_MS = 20_000;

export const OFFLINE =
  "The user's phone is not connected. Ask them to open the app on their phone, then try again.";
export const TIMEOUT = "The user's phone did not answer in time. Ask them to keep the app open.";
export const CHANGED = "The user's phone changed since this was approved. Try again.";
export const TOKEN_RUN = "The user's phone is not used for a message sent with a token.";
export const CALENDAR_ASK = "Let this bot read your phone's calendar?";
export const CONTACTS_ASK = "Let this bot look up someone in your phone's contacts?";
export const REMINDERS_ASK = "Let this bot read your phone's reminders?";
export const EVENT_ASK = "Add this event to your phone's calendar?";
export const REMINDER_ASK = "Add this reminder to your phone?";
/** A write's card, first line, when the run read outside content before it asked. */
export const PHONE_WRITE_TAINTED_LINE = "This run read outside content before asking.";
/** A write's card line, after that one, when an earlier write of this run may have been made. */
export const PHONE_WRITE_UNSURE_LINE = "An earlier try may have added this already.";
export const SECRET_ON_CARD =
  "This holds a secret of the bot's, which the approval card cannot show. Leave it out.";
export const CONTACTS_QUERY =
  "query must be part of one person's name, with at least two letters or digits.";
/** What each effect keeps of a read instead of its content. */
export const PHONE_READ_NOTE =
  "Calendar content is not kept; call phone_calendar_read again to see it.";
export const PHONE_CONTACTS_NOTE =
  "Contacts are not kept; call phone_contacts_search again to see them.";
export const PHONE_LOCATION_NOTE = "The location is not kept; call phone_location again to see it.";
export const PHONE_REMINDERS_NOTE =
  "Reminders are not kept; call phone_reminders_read again to see them.";
/** How many contacts searches one run may make. */
export const PHONE_CONTACTS_SEARCHES_PER_RUN = 3;
/** How many writes to the phone, of either kind, one run may make. */
export const PHONE_WRITES_PER_RUN = 3;
export const STALE = "The user's phone gave an old reading. Try again.";

type WithoutRun<T> = T extends unknown ? Omit<T, "botId" | "runId"> : never;

/** One read or write a call asks for, prepared from its arguments. */
export interface PhoneReadPlan {
  /** What the phone is sent, besides the bot and the run. */
  request: WithoutRun<
    | PhoneCalendarReadRequest
    | PhoneContactsSearchRequest
    | PhoneLocationRequest
    | PhoneRemindersReadRequest
    | PhoneCalendarCreateRequest
    | PhoneReminderCreateRequest
  >;
  /** Its question is ours alone (the card renders it as Markdown); what the model wrote goes in
   * the detail. */
  card: { text: string; detail?: string; detailFormat?: "code" };
  /** No earlier read stands for the owner's consent: only this call's own card. */
  everyCallAsks?: boolean;
  /**
   * The answer as the model gets it and what the effect keeps instead; why it cannot be used when
   * the phone answered something it should not have; null when it is no answer at all.
   */
  read(
    answer: unknown,
    answeredInMs: number,
  ): { value: unknown; kept: Record<string, unknown> } | { error: string } | null;
}

export interface PhoneTool {
  capability: DeviceCapability;
  /** What the model is told when the phone could not do it. */
  cannot: string;
  /**
   * A write: its card shows the whole item, every call asks (consent never carries), and when it
   * may have been written without a readable answer, the model is told so (`unsure`).
   */
  write?: boolean;
  /** The switch in the app's Phone settings. */
  setting: string;
  /** The log line of a read that failed; it carries the failure's kind only. */
  failed: string;
  /** The question of a call whose arguments cannot be read. */
  ask: string;
  plan(args: Record<string, unknown>): PhoneReadPlan | { error: string };
  /** The phone's error codes besides off, permission and unavailable, as the model is told. */
  errors?: Record<string, string>;
  /** How many calls of these kinds one run may make, and what the model is told past it. */
  perRun?: { reads: number; refusal: string; kinds?: readonly string[] };
}

export const WRITES_PER_RUN = {
  reads: PHONE_WRITES_PER_RUN,
  refusal: `A run may write to the user's phone at most ${PHONE_WRITES_PER_RUN} times. Ask the user to add the rest.`,
  kinds: PHONE_WRITE_TOOL_NAMES,
};

/** What a write that got no readable answer may have done, as the model is told. */
export const unsure = (why: string) =>
  `The user's phone ${why}, so it may have been added. Ask the user before trying again.`;

/** The result a write keeps when it may have been made: the marker the next card looks for. */
export const unsureResult = (error: string) => ({ error, uncertain: true });

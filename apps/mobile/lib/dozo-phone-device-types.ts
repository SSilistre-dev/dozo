import type {
  PhoneCalendarRequest,
  PhoneCalendarValue,
  PhonePermission,
} from "./dozo-phone-calendar";
import type { PhoneCalendarCreateValue } from "./dozo-phone-calendar-write";
import type { PhoneContactsRequest, PhoneContactsValue } from "./dozo-phone-contacts";
import type { PhoneLocationRequest, PhoneLocationValue } from "./dozo-phone-location";
import type { PhoneRemindersRequest, PhoneRemindersValue } from "./dozo-phone-reminders";
import type { PhoneReminderCreateValue } from "./dozo-phone-reminders-write";

// The kinds of the phone's data, what the phone keeps per account and the dependencies of its
// device connection (dozo-phone-device.ts).

export const PHONE_CAPABILITIES_HEADER = "x-dozo-device-capabilities";
export const MAX_MESSAGE_BYTES = 1024 * 1024;
export const UNSUPPORTED = "Not supported on this phone";
export const RETRY_MIN_MS = 1_000;
export const RETRY_MAX_MS = 60_000;
/** A connection that lasted this long starts the backoff over when it drops. */
export const STABLE_MS = 30_000;

/** What a bot may do with the phone's data, in the order the phone declares it. */
export const PHONE_KINDS = [
  "calendar",
  "contacts",
  "location",
  "reminders",
  "calendar-write",
  "reminders-write",
] as const;
export type PhoneKind = (typeof PHONE_KINDS)[number];
export type Switches = Record<PhoneKind, boolean>;
export const ALL_OFF: Switches = {
  calendar: false,
  contacts: false,
  location: false,
  reminders: false,
  "calendar-write": false,
  "reminders-write": false,
};

type Paired = { deviceId: string; token: string };
/** What the phone keeps per server and account; each kind is off until switched on here. */
export type Saved = Switches & { device?: Paired };
export type PhoneAccount = { origin: string; userId: string };
export type PhonePlatform = "ios" | "android";
export type Frame = { value: unknown } | { done: true } | { error: string };

export type PhoneSocket = {
  onopen: (() => void) | null;
  onmessage: ((event: { data?: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
};

export type PhoneDeviceDeps = {
  /** The signed-in account on the current server; null when signed out. Throws when it cannot tell. */
  account(): Promise<PhoneAccount | null>;
  load(key: string): Promise<string | null>;
  save(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  pair(
    origin: string,
    device: { name: string; platform: PhonePlatform },
  ): Promise<{ deviceId: string; userId: string; token: string }>;
  unpair(origin: string, token: string): Promise<void>;
  connect(url: string, headers: Record<string, string>): PhoneSocket;
  calendar: PhoneReader<PhoneCalendarRequest, PhoneCalendarValue>;
  contacts: PhoneReader<PhoneContactsRequest, PhoneContactsValue>;
  location: PhoneReader<PhoneLocationRequest, PhoneLocationValue>;
  reminders: PhoneReader<PhoneRemindersRequest, PhoneRemindersValue>;
  /** A write gets the item as the server sent it, and checks it itself. */
  "calendar-write": PhoneReader<unknown, PhoneCalendarCreateValue>;
  "reminders-write": PhoneReader<unknown, PhoneReminderCreateValue>;
  foreground(): boolean;
  /** Calls back when the app's state, server or session changes. */
  watch(listener: () => void): () => void;
  device(): { name: string; platform: PhonePlatform } | null;
  now(): number;
  later(run: () => void, ms: number): () => void;
  random(): number;
  report(error: unknown): void;
};

/** One kind of the phone's data: its native module, the system's permission and its read (or write). */
export type PhoneReader<Request, Value> = {
  available(): boolean;
  permission(): Promise<PhonePermission>;
  request(): Promise<PhonePermission>;
  read(request: Request): Promise<Value>;
};

export type PhoneSettings = { ready: boolean } & Switches;
export type PhoneSwitchResult = "done" | "denied" | "unavailable";

export type Connection = {
  socket: PhoneSocket;
  key: string;
  token: string;
  capabilities: string;
  origin: string;
  openedAt: number | null;
};

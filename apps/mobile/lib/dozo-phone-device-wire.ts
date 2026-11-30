import { USER_DEVICE_CONNECT_PATH } from "@rakazo/contracts";
import { PhoneReadError } from "./dozo-phone-calendar";
import type {
  Frame,
  PhoneAccount,
  PhoneDeviceDeps,
  PhoneKind,
  Saved,
  Switches,
} from "./dozo-phone-device-types";
import { ALL_OFF, MAX_MESSAGE_BYTES, PHONE_KINDS } from "./dozo-phone-device-types";

// What the phone's device connection reads without holding any state: its storage key, the saved
// switches, what each request method answers and what the phone declares (dozo-phone-device.ts).

/** A SecureStore key: letters, digits, `.`, `-` and `_` only, so the rest is written as `_hex_`. */
export function phoneStorageKey(account: PhoneAccount): string {
  const safe = (text: string) =>
    text.replace(/[^A-Za-z0-9.-]/g, (char) => `_${char.charCodeAt(0).toString(16)}_`);
  return `dozo.phone.${safe(account.origin)}.${safe(account.userId)}`;
}

function utf8Bytes(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code >= 0xd800 && code < 0xdc00 ? 4 : 3;
    if (code >= 0xd800 && code < 0xdc00) index++;
  }
  return bytes;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A message the server sent as the object it is, or null when it is too large or not one. */
export function parseMessage(data: unknown): Record<string, unknown> | null {
  if (typeof data !== "string") return null;
  if (data.length > MAX_MESSAGE_BYTES || utf8Bytes(data) > MAX_MESSAGE_BYTES) return null;
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }
  return isRecord(message) ? message : null;
}

export const validId = (id: unknown): id is string =>
  typeof id === "string" && id.length > 0 && id.length <= 64;

export const anyOn = (switches: Switches) => PHONE_KINDS.some((kind) => switches[kind]);

export function readSaved(text: string | null): Saved {
  if (!text) return { ...ALL_OFF };
  try {
    const value: unknown = JSON.parse(text);
    if (!isRecord(value)) return { ...ALL_OFF };
    const device = value.device;
    const paired =
      isRecord(device) && typeof device.deviceId === "string" && typeof device.token === "string"
        ? { deviceId: device.deviceId, token: device.token }
        : undefined;
    const saved: Saved = { ...ALL_OFF, ...(paired ? { device: paired } : {}) };
    for (const kind of PHONE_KINDS) saved[kind] = value[kind] === true && Boolean(paired);
    return saved;
  } catch {
    return { ...ALL_OFF };
  }
}

export function socketUrl(origin: string): string {
  const url = new URL(USER_DEVICE_CONNECT_PATH, origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

type Method = { kind: PhoneKind; read(request: Record<string, unknown>): Promise<unknown> };

/** Each request method: its kind, and its read; a request it cannot read throws its code. */
export function phoneMethods(deps: PhoneDeviceDeps) {
  return new Map<string, Method>([
    [
      "phoneCalendarRead",
      {
        kind: "calendar",
        read: (request) =>
          deps.calendar.read({
            from: String(request.from),
            to: String(request.to),
            ...(typeof request.query === "string" ? { query: request.query } : {}),
            limit: typeof request.limit === "number" ? request.limit : 50,
          }),
      },
    ],
    [
      "phoneContactsSearch",
      {
        kind: "contacts",
        read: ({ query, field, limit }) => {
          if (typeof query !== "string" || (field !== "phone" && field !== "email")) {
            throw new PhoneReadError("contacts-query");
          }
          return deps.contacts.read({
            query,
            field,
            limit: typeof limit === "number" ? limit : 10,
          });
        },
      },
    ],
    [
      "phoneLocation",
      {
        kind: "location",
        read: ({ precision }) =>
          deps.location.read({ precision: precision === "precise" ? "precise" : "approximate" }),
      },
    ],
    [
      "phoneRemindersRead",
      {
        kind: "reminders",
        read: ({ list, due, includeDone, limit }) =>
          deps.reminders.read({
            ...(typeof list === "string" ? { list } : {}),
            ...(isRecord(due) && typeof due.from === "string" && typeof due.to === "string"
              ? { due: { from: due.from, to: due.to } }
              : {}),
            includeDone: includeDone === true,
            limit: typeof limit === "number" ? limit : 50,
          }),
      },
    ],
    // Create only: there is no method that changes or deletes what is on the phone.
    [
      "phoneCalendarCreate",
      { kind: "calendar-write", read: ({ event }) => deps["calendar-write"].read(event) },
    ],
    [
      "phoneReminderCreate",
      { kind: "reminders-write", read: ({ reminder }) => deps["reminders-write"].read(reminder) },
    ],
  ]);
}

export async function answerRequest(
  deps: PhoneDeviceDeps,
  saved: { key: string; value: Saved } | null,
  key: string,
  { kind, read }: Method,
  request: Record<string, unknown>,
): Promise<Frame[]> {
  if (saved?.key !== key || !saved.value[kind]) return [{ error: `${kind}-off` }];
  if (!deps[kind].available()) return [{ error: `${kind}-unavailable` }];
  try {
    return [{ value: await read(request) }, { done: true }];
  } catch (error) {
    return [{ error: error instanceof PhoneReadError ? error.code : `${kind}-unavailable` }];
  }
}

/** The kinds switched on, in this build, and allowed by the system, as the header lists them. */
export async function declaredKinds(deps: PhoneDeviceDeps, value: Saved): Promise<string> {
  const kinds: PhoneKind[] = [];
  for (const kind of PHONE_KINDS) {
    if (!value[kind] || !deps[kind].available()) continue;
    if ((await deps[kind].permission()) === "granted") kinds.push(kind);
  }
  return kinds.join(",");
}

import { USER_DEVICE_PAIR_PATH, USER_DEVICE_PATH } from "@rakazo/contracts";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { AppState, Platform } from "react-native";
import {
  captureApiRequestContext,
  currentApiBase,
  fetchMobileJson,
  rpc,
  subscribeApiBase,
} from "./api/api";
import { serverHeaders } from "./api/server-headers";
import {
  currentSessionGeneration,
  loadSessionToken,
  subscribeSessionGeneration,
} from "./api/session";
import {
  calendarAvailable,
  calendarPermission,
  readCalendar,
  requestCalendarPermission,
} from "./dozo-phone-calendar";
import {
  calendarWritePermission,
  createCalendarEvent,
  requestCalendarWritePermission,
} from "./dozo-phone-calendar-write";
import {
  contactsAvailable,
  contactsPermission,
  requestContactsPermission,
  searchContacts,
} from "./dozo-phone-contacts";
import type { PhoneDevice } from "./dozo-phone-device-connection";
import { createPhoneDevice } from "./dozo-phone-device-connection";
import type {
  PhoneAccount,
  PhoneDeviceDeps,
  PhonePlatform,
  PhoneSocket,
} from "./dozo-phone-device-types";
import { isRecord } from "./dozo-phone-device-wire";
import type { Later } from "./dozo-phone-location";
import {
  locationAvailable,
  locationPermission,
  readLocation,
  requestLocationPermission,
} from "./dozo-phone-location";
import {
  readReminders,
  remindersAvailable,
  remindersPermission,
  requestRemindersPermission,
} from "./dozo-phone-reminders";
import { createReminder } from "./dozo-phone-reminders-write";
import { isRelayOrigin } from "./dozo-relay-connection";
import { isForegroundState } from "./platform/app-foreground";
import { reportMobileError } from "./platform/monitoring";

export { createPhoneDevice } from "./dozo-phone-device-connection";
export type {
  PhoneAccount,
  PhoneDeviceDeps,
  PhoneKind,
  PhoneSettings,
  PhoneSocket,
  PhoneSwitchResult,
} from "./dozo-phone-device-types";
export { MAX_MESSAGE_BYTES } from "./dozo-phone-device-types";
export { phoneStorageKey } from "./dozo-phone-device-wire";

/**
 * The phone as a paired device of its account (wire contract: the paired-computer connection,
 * with phone requests). It pairs once a kind of data is switched on, keeps one WebSocket open
 * while the app is in the foreground and signed in to a direct server, and answers the server's
 * requests from the phone's own data. It never connects to a paired computer over the relay, which
 * carries no WebSocket. What each kind declares is sent on connecting, so the server offers only
 * what is switched on and allowed by the system.
 */

const originOf = (url: string) => new URL(url).origin;

let cachedAccount: { apiBase: string; generation: number; userId: string } | null = null;

async function signedInAccount(): Promise<PhoneAccount | null> {
  const apiBase = currentApiBase();
  const generation = currentSessionGeneration();
  if (!(await loadSessionToken())) return null;
  const origin = originOf(apiBase);
  if (isRelayOrigin(origin)) return { origin, userId: "" };
  if (cachedAccount?.apiBase !== apiBase || cachedAccount.generation !== generation) {
    const me = await rpc("me");
    cachedAccount = { apiBase, generation, userId: me.userId };
  }
  return { origin, userId: cachedAccount.userId };
}

function serverError(status: number, body: unknown): Error {
  const message = isRecord(body) && typeof body.error === "string" ? body.error : "";
  return new Error(message || `Request failed (${status})`);
}

async function pairPhone(origin: string, device: { name: string; platform: PhonePlatform }) {
  const context = await captureApiRequestContext(null);
  if (originOf(context.apiBase) !== origin) throw new Error("The server changed");
  const { response, body } = await fetchMobileJson<unknown>(
    `${context.apiBase}${USER_DEVICE_PAIR_PATH}`,
    {
      method: "POST",
      headers: {
        origin: "rakazo://",
        "content-type": "application/json",
        ...context.headers,
      },
      body: JSON.stringify(device),
    },
    null,
    context.apiBase,
  );
  if (
    !response.ok ||
    !isRecord(body) ||
    typeof body.deviceId !== "string" ||
    typeof body.userId !== "string" ||
    typeof body.token !== "string"
  ) {
    throw serverError(response.status, body);
  }
  return { deviceId: body.deviceId, userId: body.userId, token: body.token };
}

async function deviceRequest(origin: string, token: string, path: string, method: string) {
  const apiBase = currentApiBase();
  const { response } = await fetchMobileJson<unknown>(
    `${origin}${path}`,
    { method, headers: { origin: "rakazo://", authorization: `Bearer ${token}` } },
    null,
    originOf(apiBase) === origin ? apiBase : origin,
  );
  return response;
}

function phoneName(): { name: string; platform: PhonePlatform } | null {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return null;
  const fallback = Platform.OS === "ios" ? "iPhone" : "Android";
  const name = (Constants.deviceName ?? "").trim().slice(0, 128) || fallback;
  return { name, platform: Platform.OS };
}

type RnWebSocket = new (
  url: string,
  protocols: string[] | undefined,
  options: { headers: Record<string, string> },
) => PhoneSocket;

const later: Later = (run, ms) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

export function appPhoneDeviceDeps(): PhoneDeviceDeps {
  return {
    account: signedInAccount,
    load: (key) => SecureStore.getItemAsync(key),
    save: (key, value) => SecureStore.setItemAsync(key, value),
    remove: (key) => SecureStore.deleteItemAsync(key),
    pair: pairPhone,
    async unpair(origin, token) {
      const response = await deviceRequest(origin, token, `${USER_DEVICE_PATH}/self`, "DELETE");
      if (!response.ok && response.status !== 401) throw serverError(response.status, null);
    },
    connect(url, headers) {
      const Socket = WebSocket as unknown as RnWebSocket;
      return new Socket(url, undefined, {
        headers: { ...serverHeaders(currentApiBase()), ...headers },
      });
    },
    calendar: {
      available: calendarAvailable,
      permission: calendarPermission,
      request: requestCalendarPermission,
      read: readCalendar,
    },
    contacts: {
      available: contactsAvailable,
      permission: contactsPermission,
      request: requestContactsPermission,
      read: searchContacts,
    },
    location: {
      available: locationAvailable,
      permission: locationPermission,
      request: requestLocationPermission,
      read: (request) => readLocation(request, later),
    },
    reminders: {
      available: remindersAvailable,
      permission: remindersPermission,
      request: requestRemindersPermission,
      read: readReminders,
    },
    "calendar-write": {
      available: calendarAvailable,
      permission: calendarWritePermission,
      request: requestCalendarWritePermission,
      read: (event) => createCalendarEvent(event),
    },
    "reminders-write": {
      available: remindersAvailable,
      permission: remindersPermission,
      request: requestRemindersPermission,
      read: createReminder,
    },
    foreground: () => isForegroundState(AppState.currentState),
    watch(listener) {
      const appState = AppState.addEventListener("change", listener);
      const server = subscribeApiBase(listener);
      const session = subscribeSessionGeneration(listener);
      return () => {
        appState.remove();
        server();
        session();
      };
    },
    device: phoneName,
    now: () => Date.now(),
    later,
    random: Math.random,
    report: (error) => reportMobileError(error, "rpc.transport", { source: "phone-device" }),
  };
}

let shared: PhoneDevice | null = null;

/** The app's one phone device, created on first use. */
export function phoneDevice(): PhoneDevice {
  shared ??= createPhoneDevice(appPhoneDeviceDeps());
  return shared;
}

/** Started by the root layout once the saved server is restored; returns the stop. */
export function startPhoneDevice(): () => void {
  return phoneDevice().start();
}

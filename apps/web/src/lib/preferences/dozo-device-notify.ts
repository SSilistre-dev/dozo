import type { ChatAlert, DozoNotifyLevel } from "@rakazo/contracts";
import { DOZO_NOTIFY_LEVELS, dozoNotifyAllows } from "@rakazo/contracts";
import { createStoredPreference } from "./stored-preference";

/**
 * How much this browser or desktop app shows notifications, kept on the device: everything, only
 * what needs the person, or nothing. Phones keep theirs on the server, by push token.
 */
export const dozoDeviceNotifyPreference = createStoredPreference<DozoNotifyLevel>({
  key: "dozo.notifications.device",
  parse: (raw) => DOZO_NOTIFY_LEVELS.find((level) => level === raw) ?? "all",
  serialize: (level) => (level === "all" ? null : level),
});

export function dozoDeviceNotifies(kind: ChatAlert["kind"]): boolean {
  return dozoNotifyAllows(dozoDeviceNotifyPreference.get(), kind);
}

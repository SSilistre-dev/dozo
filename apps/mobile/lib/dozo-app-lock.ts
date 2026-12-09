import { bestEffort } from "@rakazo/logging/best-effort";
import * as SecureStore from "expo-secure-store";
import { AppState } from "react-native";
import { type DozoAppLockSetting, lockOnReturn, readAppLockSetting } from "./dozo-app-lock-timing";

/**
 * App lock: Face ID, Touch ID or the device passcode when the app opens, and again after it has
 * been away for the chosen minutes. Kept on this phone only; the server has no field for it.
 */

type DozoAppLockMethod = "face" | "fingerprint" | "passcode";

const KEY = "dozo.appLock";

type State = {
  /** undefined until the stored setting is read. */
  setting: DozoAppLockSetting | undefined;
  locked: boolean;
  /** A system prompt of ours is up: the app leaving for it is not the app being left. */
  authenticating: boolean;
};

let state: State = { setting: undefined, locked: false, authenticating: false };
let awaySince: number | null = null;
const listeners = new Set<() => void>();

function update(next: Partial<State>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

export const appLockState = () => state;
export function subscribeAppLock(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Read at import, so the answer is in before the splash screen goes. The keychain refuses while
 * the phone is locked, as when iOS starts the app in the background: the cover then stays and
 * the read runs again when the app comes to the front. Refused in front, the keychain is broken
 * and the lock stays off rather than shutting the person out.
 */
function readStoredSetting() {
  void SecureStore.getItemAsync(KEY).then(
    (stored) => {
      const setting = readAppLockSetting(stored);
      if (state.setting === undefined) update({ setting, locked: setting !== null });
    },
    () => {
      if (state.setting === undefined && AppState.currentState === "active")
        update({ setting: null });
    },
  );
}
readStoredSetting();

export function setAppLockSetting(setting: DozoAppLockSetting) {
  update({ setting });
  void bestEffort(
    "save the app lock choice",
    SecureStore.setItemAsync(KEY, setting === null ? "off" : String(setting)),
  );
}

export function noteAppAway(now: number) {
  if (!state.authenticating && awaySince === null) awaySince = now;
}

export function noteAppBack(now: number) {
  if (state.setting === undefined) readStoredSetting();
  const lock = !state.authenticating && lockOnReturn(state.setting ?? null, awaySince, now);
  awaySince = null;
  if (lock) update({ locked: true });
}

/** Signed out there is nothing to guard, and sign-in asks for the password anyway. */
export function releaseAppLock() {
  if (state.locked) update({ locked: false });
}

const localAuthentication = () => import("expo-local-authentication");

/** What unlocks this phone, or null where it has no passcode. Throws when it cannot tell. */
async function enrolledMethod(): Promise<DozoAppLockMethod | null> {
  const auth = await localAuthentication();
  const level = await auth.getEnrolledLevelAsync();
  if (level < auth.SecurityLevel.SECRET) return null;
  if (level === auth.SecurityLevel.SECRET) return "passcode";
  const types = await auth.supportedAuthenticationTypesAsync();
  if (types.includes(auth.AuthenticationType.FACIAL_RECOGNITION)) return "face";
  if (types.includes(auth.AuthenticationType.FINGERPRINT)) return "fingerprint";
  return "passcode";
}

/** null also where the module is missing (web, a build without it): the setting stays hidden. */
export const appLockMethod = async () =>
  (await bestEffort("read how this phone unlocks", enrolledMethod())) ?? null;

/**
 * Asks the phone's owner to prove it is them, with the passcode as fallback. Unlocks on success.
 * A phone whose passcode was removed has no way to answer, so the lock turns itself off: only the
 * owner can remove a passcode.
 */
export async function authenticateAppLock(promptMessage: string): Promise<boolean> {
  if (state.authenticating) return false;
  update({ authenticating: true });
  try {
    if ((await enrolledMethod()) === null) {
      setAppLockSetting(null);
      update({ locked: false });
      return true;
    }
    const auth = await localAuthentication();
    const result = await auth.authenticateAsync({ promptMessage, disableDeviceFallback: false });
    if (result.success) update({ locked: false });
    return result.success;
  } catch {
    return false;
  } finally {
    awaySince = null;
    update({ authenticating: false });
  }
}

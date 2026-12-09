// @vitest-environment jsdom
import { deferred, flush } from "@rakazo/core/test-async";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  appState: "active",
  platform: { OS: "ios" },
  listeners: new Set<(next: string) => void>(),
}));
const auth = vi.hoisted(() => ({
  getEnrolledLevelAsync: vi.fn<() => Promise<number>>(),
  supportedAuthenticationTypesAsync: vi.fn<() => Promise<number[]>>(),
  authenticateAsync:
    vi.fn<
      (options: {
        promptMessage: string;
        disableDeviceFallback: boolean;
      }) => Promise<{ success: boolean }>
    >(),
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2, IRIS: 3 },
}));

// The app lock reads the app's state and draws over every screen: react-native stood in.
vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return native.appState;
    },
    addEventListener: (_event: string, listener: (next: string) => void) => {
      native.listeners.add(listener);
      return { remove: () => native.listeners.delete(listener) };
    },
  },
  Platform: native.platform,
  StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {} },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Modal: ({ children, onRequestClose }: { children?: ReactNode; onRequestClose: () => void }) => (
    <dialog open>
      {children}
      <button type="button" onClick={onRequestClose}>
        Back
      </button>
    </dialog>
  ),
}));
vi.mock("expo-local-authentication", () => auth);
vi.mock("react-native-screens", () => ({
  FullWindowOverlay: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("./native/native", () => ({
  useMobileTokens: () => ({ background: "black" }),
  useResolvedAppearance: () => "dark",
}));
vi.mock("./query/query", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  return { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) };
});
vi.mock("../components/dozo-inbox-seigaiha", () => ({ DozoWordmark: () => <h1>wordmark</h1> }));
vi.mock("../components/native/native-action-button", () => ({
  NativeActionButton: ({
    label,
    busy,
    onPress,
  }: {
    label: string;
    busy?: boolean;
    onPress: () => void;
  }) => (
    <button type="button" disabled={busy} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("@expo/ui/community/menu", () => ({
  MenuView: ({
    title,
    actions,
    onPressAction,
    children,
  }: {
    title: string;
    actions: { id: string; title: string; state: string }[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
    children?: ReactNode;
  }) => (
    <menu aria-label={title}>
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          aria-pressed={action.state === "on"}
          onClick={() => onPressAction({ nativeEvent: { event: action.id } })}
        >
          {action.title}
        </button>
      ))}
      {children}
    </menu>
  ),
}));
vi.mock("../components/settings/settings-group", () => ({
  SettingsGroup: ({ children }: { children?: ReactNode }) => <ul>{children}</ul>,
  SettingsRow: ({ title, value }: { title: string; value?: string }) => (
    <li>
      {title}
      <b>{value}</b>
    </li>
  ),
  SettingsSwitch: ({
    label,
    value,
    disabled,
    onChange,
  }: {
    label: string;
    value: boolean;
    disabled?: boolean;
    onChange: (value: boolean) => void;
  }) => (
    <li>
      <label>
        <input
          type="checkbox"
          checked={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        {label}
      </label>
    </li>
  ),
}));

const KEY = "dozo.appLock";
const minute = 60_000;

type Read = string | null | Error | Promise<string | null>;

/** A fresh app start: the lock reads its stored choice at import, one answer per read. */
async function load(...reads: Read[]) {
  vi.resetModules();
  const store = await import("expo-secure-store");
  for (const read of reads) {
    if (read instanceof Error) vi.mocked(store.getItemAsync).mockRejectedValueOnce(read);
    else if (read instanceof Promise) vi.mocked(store.getItemAsync).mockReturnValueOnce(read);
    else vi.mocked(store.getItemAsync).mockResolvedValueOnce(read);
  }
  const lock = await import("./dozo-app-lock");
  const { DozoAppLock } = await import("../components/dozo-app-lock");
  const { DozoAppLockRows } = await import("../components/dozo-app-lock-rows");
  const { queryClient } = await import("./query/query");
  queryClient.clear();
  await flush();
  return { lock, store, DozoAppLock, DozoAppLockRows };
}

let root: Root;
let container: HTMLDivElement;

async function render(node: ReactNode) {
  await act(async () => root.render(node));
  await act(() => flush());
}
const settle = (check: () => void) => act(() => vi.waitFor(check));
const covered = () => container.querySelector("h1") !== null;
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((entry) => entry.textContent === label);
const checkbox = () => container.querySelector<HTMLInputElement>("input[type=checkbox]");

async function appGoes(next: string) {
  await act(async () => {
    native.appState = next;
    for (const listener of [...native.listeners]) listener(next);
  });
  await act(() => flush());
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  native.appState = "active";
  native.platform.OS = "ios";
  native.listeners.clear();
  auth.getEnrolledLevelAsync.mockReset().mockResolvedValue(auth.SecurityLevel.BIOMETRIC_STRONG);
  auth.supportedAuthenticationTypesAsync
    .mockReset()
    .mockResolvedValue([auth.AuthenticationType.FACIAL_RECOGNITION]);
  auth.authenticateAsync.mockReset().mockResolvedValue({ success: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("the stored choice", () => {
  it("opens locked when a lock is stored", async () => {
    const { lock } = await load("5");
    expect(lock.appLockState()).toEqual({ setting: 5, locked: true, authenticating: false });
  });

  it("opens unlocked when the lock is off or was never set", async () => {
    for (const stored of ["off", null]) {
      const { lock } = await load(stored);
      expect(lock.appLockState()).toEqual({ setting: null, locked: false, authenticating: false });
    }
  });

  it("leaves the lock off when the keychain refuses while the app is in front", async () => {
    const { lock } = await load(new Error("keychain broken"));
    expect(lock.appLockState()).toMatchObject({ setting: null, locked: false });
  });

  it("waits for the front when the keychain refuses in the background", async () => {
    native.appState = "background";
    const { lock, store } = await load(new Error("phone locked"), "5");
    expect(lock.appLockState().setting).toBeUndefined();
    native.appState = "active";
    lock.noteAppBack(1000);
    expect(lock.appLockState().locked).toBe(false);
    await flush();
    expect(store.getItemAsync).toHaveBeenCalledTimes(2);
    expect(lock.appLockState()).toMatchObject({ setting: 5, locked: true });
  });

  it("keeps a choice made before the stored one arrives", async () => {
    const read = deferred<string | null>();
    const { lock } = await load(read.promise);
    lock.setAppLockSetting(1);
    read.resolve("15");
    await flush();
    expect(lock.appLockState()).toMatchObject({ setting: 1, locked: false });
  });

  it("keeps a choice made before the keychain refuses", async () => {
    const read = deferred<string | null>();
    const { lock } = await load(read.promise);
    lock.setAppLockSetting(15);
    read.reject(new Error("keychain broken"));
    await flush();
    expect(lock.appLockState().setting).toBe(15);
  });

  it("saves the choice on this phone and tells subscribers", async () => {
    const { lock, store } = await load(null);
    const listener = vi.fn();
    const unsubscribe = lock.subscribeAppLock(listener);
    lock.setAppLockSetting(5);
    expect(lock.appLockState().setting).toBe(5);
    expect(store.setItemAsync).toHaveBeenLastCalledWith(KEY, "5");
    lock.setAppLockSetting(null);
    expect(store.setItemAsync).toHaveBeenLastCalledWith(KEY, "off");
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    lock.setAppLockSetting(1);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("locking again", () => {
  it("locks after the chosen minutes away, counted from when it first left", async () => {
    const { lock } = await load("5");
    lock.releaseAppLock();
    lock.noteAppAway(0);
    lock.noteAppBack(5 * minute - 1);
    expect(lock.appLockState().locked).toBe(false);
    lock.noteAppAway(0);
    lock.noteAppAway(4 * minute);
    lock.noteAppBack(5 * minute);
    expect(lock.appLockState().locked).toBe(true);
  });

  it("releases only a locked app", async () => {
    const { lock } = await load(null);
    const listener = vi.fn();
    lock.subscribeAppLock(listener);
    lock.releaseAppLock();
    expect(listener).not.toHaveBeenCalled();
    const second = await load("0");
    second.lock.releaseAppLock();
    expect(second.lock.appLockState().locked).toBe(false);
  });

  it("does not count the app leaving for its own unlock prompt", async () => {
    const { lock } = await load("5");
    lock.releaseAppLock();
    lock.noteAppAway(0);
    const answer = deferred<{ success: boolean }>();
    auth.authenticateAsync.mockReturnValueOnce(answer.promise);
    const asking = lock.authenticateAppLock("Unlock");
    expect(lock.appLockState().authenticating).toBe(true);
    expect(await lock.authenticateAppLock("Unlock")).toBe(false);
    lock.noteAppBack(60 * minute);
    lock.noteAppAway(0);
    expect(lock.appLockState().locked).toBe(false);
    answer.resolve({ success: true });
    expect(await asking).toBe(true);
    lock.noteAppBack(60 * minute);
    expect(lock.appLockState()).toMatchObject({ locked: false, authenticating: false });
    expect(auth.authenticateAsync).toHaveBeenCalledOnce();
  });
});

describe("unlocking", () => {
  it("unlocks when the owner proves it is them, with the passcode as fallback", async () => {
    const { lock } = await load("5");
    expect(await lock.authenticateAppLock("Unlock")).toBe(true);
    expect(auth.authenticateAsync).toHaveBeenCalledWith({
      promptMessage: "Unlock",
      disableDeviceFallback: false,
    });
    expect(lock.appLockState()).toEqual({ setting: 5, locked: false, authenticating: false });
  });

  it("stays locked when the check fails", async () => {
    auth.authenticateAsync.mockResolvedValue({ success: false });
    const { lock } = await load("5");
    expect(await lock.authenticateAppLock("Unlock")).toBe(false);
    expect(lock.appLockState()).toMatchObject({ locked: true, authenticating: false });
  });

  it("turns the lock off on a phone whose passcode was removed", async () => {
    auth.getEnrolledLevelAsync.mockResolvedValue(auth.SecurityLevel.NONE);
    const { lock, store } = await load("5");
    expect(await lock.authenticateAppLock("Unlock")).toBe(true);
    expect(auth.authenticateAsync).not.toHaveBeenCalled();
    expect(lock.appLockState()).toMatchObject({ setting: null, locked: false });
    expect(store.setItemAsync).toHaveBeenLastCalledWith(KEY, "off");
  });

  it("stays locked when the phone cannot tell how it unlocks", async () => {
    auth.getEnrolledLevelAsync.mockRejectedValue(new Error("no native module"));
    const { lock } = await load("5");
    expect(await lock.authenticateAppLock("Unlock")).toBe(false);
    expect(lock.appLockState()).toMatchObject({ locked: true, authenticating: false });
  });
});

describe("how this phone unlocks", () => {
  it.each([
    ["face", 3, [2]],
    ["fingerprint", 3, [1]],
    ["passcode", 2, [3]],
    ["passcode", 1, [2]],
    [null, 0, [2]],
  ] as const)("reads %s", async (method, level, types) => {
    auth.getEnrolledLevelAsync.mockResolvedValue(level);
    auth.supportedAuthenticationTypesAsync.mockResolvedValue([...types]);
    const { lock } = await load(null);
    expect(await lock.appLockMethod()).toBe(method);
  });

  it("reads nothing where the module is missing", async () => {
    auth.getEnrolledLevelAsync.mockRejectedValue(new Error("no native module"));
    const { lock } = await load(null);
    expect(await lock.appLockMethod()).toBeNull();
  });
});

describe("the cover", () => {
  it("covers a locked app, asks once on its own, and the button asks again", async () => {
    const first = deferred<{ success: boolean }>();
    auth.authenticateAsync.mockReturnValueOnce(first.promise);
    const { DozoAppLock } = await load("5");
    await render(<DozoAppLock ready signedIn />);
    expect(covered()).toBe(true);
    expect(button("Unlock")?.disabled).toBe(true);
    await act(async () => first.resolve({ success: false }));
    await settle(() => expect(button("Unlock")?.disabled).toBe(false));
    expect(auth.authenticateAsync).toHaveBeenCalledExactlyOnceWith({
      promptMessage: "Unlock",
      disableDeviceFallback: false,
    });

    // Back from the background it does not ask again on its own.
    await appGoes("background");
    await appGoes("active");
    expect(auth.authenticateAsync).toHaveBeenCalledOnce();

    await act(async () => button("Unlock")?.click());
    await settle(() => expect(covered()).toBe(false));
    expect(auth.authenticateAsync).toHaveBeenCalledTimes(2);
  });

  it("covers without a button while the stored choice is read", async () => {
    const read = deferred<string | null>();
    const { DozoAppLock } = await load(read.promise);
    await render(<DozoAppLock ready signedIn={undefined} />);
    expect(covered()).toBe(true);
    expect(button("Unlock")).toBeUndefined();
    await act(async () => read.resolve("off"));
    await act(() => flush());
    expect(covered()).toBe(false);
  });

  it("shows nothing until the app is ready", async () => {
    const { DozoAppLock } = await load("5");
    await render(<DozoAppLock ready={false} signedIn />);
    expect(container.innerHTML).toBe("");
    expect(auth.authenticateAsync).not.toHaveBeenCalled();
  });

  it("releases the lock when signed out and never covers", async () => {
    const { lock, DozoAppLock } = await load("5");
    await render(<DozoAppLock ready signedIn={false} />);
    expect(container.innerHTML).toBe("");
    expect(lock.appLockState().locked).toBe(false);
    await appGoes("inactive");
    expect(container.innerHTML).toBe("");
    expect(auth.authenticateAsync).not.toHaveBeenCalled();
  });

  it("hides the chat while the app is away and locks again on return", async () => {
    const { DozoAppLock } = await load("0");
    await render(<DozoAppLock ready signedIn />);
    await settle(() => expect(covered()).toBe(false));
    await appGoes("inactive");
    expect(covered()).toBe(true);
    expect(button("Unlock")).toBeUndefined();
    await appGoes("background");
    await appGoes("active");
    await settle(() => expect(auth.authenticateAsync).toHaveBeenCalledTimes(2));
    await settle(() => expect(covered()).toBe(false));
  });

  it("does not cover the app's own system prompt", async () => {
    const { lock, DozoAppLock } = await load("5");
    await render(<DozoAppLock ready signedIn />);
    await settle(() => expect(covered()).toBe(false));
    const answer = deferred<{ success: boolean }>();
    auth.authenticateAsync.mockReturnValueOnce(answer.promise);
    let asking: Promise<boolean> | undefined;
    await act(async () => {
      asking = lock.authenticateAppLock("Lock with Face ID");
    });
    await appGoes("inactive");
    expect(covered()).toBe(false);
    await act(async () => answer.resolve({ success: true }));
    expect(await asking).toBe(true);
  });

  it("on Android is a dialog the back button cannot close", async () => {
    native.platform.OS = "android";
    auth.authenticateAsync.mockResolvedValue({ success: false });
    const { DozoAppLock } = await load("5");
    await render(<DozoAppLock ready signedIn />);
    await settle(() => expect(button("Unlock")?.disabled).toBe(false));
    await act(async () => button("Back")?.click());
    expect(container.querySelector("dialog")).not.toBeNull();
    expect(covered()).toBe(true);
  });
});

describe("the settings rows", () => {
  it("are hidden on a phone without a passcode", async () => {
    auth.getEnrolledLevelAsync.mockResolvedValue(auth.SecurityLevel.NONE);
    const { lock, DozoAppLockRows } = await load(null);
    await render(<DozoAppLockRows />);
    await act(() => lock.appLockMethod());
    await act(() => flush());
    expect(container.innerHTML).toBe("");
  });

  it("are hidden while the stored choice is read", async () => {
    const read = deferred<string | null>();
    const { DozoAppLockRows } = await load(read.promise);
    await render(<DozoAppLockRows />);
    await act(() => flush());
    expect(container.innerHTML).toBe("");
    await act(async () => read.resolve(null));
    await settle(() => expect(checkbox()).not.toBeNull());
  });

  it.each([
    ["ios", 3, [2], "Lock with Face ID"],
    ["ios", 3, [1], "Lock with Touch ID"],
    ["android", 3, [1], "Lock with fingerprint"],
    ["android", 3, [2], "Lock with passcode"],
    ["ios", 1, [], "Lock with passcode"],
  ] as const)("on %s with level %i and %j name the switch %s", async (os, level, types, label) => {
    native.platform.OS = os;
    auth.getEnrolledLevelAsync.mockResolvedValue(level);
    auth.supportedAuthenticationTypesAsync.mockResolvedValue([...types]);
    const { DozoAppLockRows } = await load(null);
    await render(<DozoAppLockRows />);
    await settle(() => expect(container.querySelector("label")?.textContent).toBe(label));
  });

  it("turn the lock on only after the owner proves it is them", async () => {
    auth.authenticateAsync.mockResolvedValueOnce({ success: false });
    const { store, DozoAppLockRows } = await load(null);
    await render(<DozoAppLockRows />);
    await settle(() => expect(checkbox()?.checked).toBe(false));
    expect(container.textContent).not.toContain("Lock after");

    await act(async () => checkbox()?.click());
    await settle(() => expect(auth.authenticateAsync).toHaveBeenCalledOnce());
    await act(() => flush());
    expect(checkbox()?.checked).toBe(false);
    expect(store.setItemAsync).not.toHaveBeenCalled();

    const answer = deferred<{ success: boolean }>();
    auth.authenticateAsync.mockReturnValueOnce(answer.promise);
    await act(async () => checkbox()?.click());
    expect(checkbox()?.disabled).toBe(true);
    await act(async () => answer.resolve({ success: true }));
    await settle(() => expect(checkbox()?.checked).toBe(true));
    expect(auth.authenticateAsync).toHaveBeenLastCalledWith({
      promptMessage: "Lock with Face ID",
      disableDeviceFallback: false,
    });
    expect(store.setItemAsync).toHaveBeenLastCalledWith(KEY, "0");
    expect(container.querySelector("b")?.textContent).toBe("Immediately");
  });

  it("set the minutes from the menu and turn off without asking", async () => {
    const { store, DozoAppLockRows } = await load("0");
    await render(<DozoAppLockRows />);
    await settle(() => expect(checkbox()?.checked).toBe(true));
    const menu = container.querySelector("menu");
    expect(menu?.getAttribute("aria-label")).toBe("Lock after");
    const choices = [...(menu?.querySelectorAll("button") ?? [])].map((entry) => entry.textContent);
    expect(choices).toEqual(["Immediately", "1 minute", "5 minutes", "15 minutes"]);
    expect(button("Immediately")?.getAttribute("aria-pressed")).toBe("true");

    await act(async () => button("5 minutes")?.click());
    expect(container.querySelector("b")?.textContent).toBe("5 minutes");
    expect(button("5 minutes")?.getAttribute("aria-pressed")).toBe("true");
    expect(store.setItemAsync).toHaveBeenLastCalledWith(KEY, "5");

    await act(async () => checkbox()?.click());
    expect(checkbox()?.checked).toBe(false);
    expect(container.querySelector("menu")).toBeNull();
    expect(store.setItemAsync).toHaveBeenLastCalledWith(KEY, "off");
    expect(auth.authenticateAsync).not.toHaveBeenCalled();
  });
});

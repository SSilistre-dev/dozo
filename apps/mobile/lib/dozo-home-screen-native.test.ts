import { beforeEach, describe, expect, it, vi } from "vitest";

let nativeModule: Record<string, unknown> | null = null;
vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => nativeModule }));

const home = await import("./dozo-home-screen-native");

const snapshot = {
  signedIn: true,
  approvals: 2,
  unreadChats: 1,
  approvalsUrl: "app://dozo-waiting",
  inboxUrl: "app://",
};
const item = {
  id: "new",
  title: "New chat",
  url: "app://dozo-new-chat",
  icon: "compose",
} as const;

describe("dozo home screen native", () => {
  beforeEach(() => {
    nativeModule = null;
  });

  it("does nothing where the module is missing (web, older builds)", () => {
    home.setWidgetSnapshot(snapshot);
    home.setShortcutItems([item]);
    home.refreshSiriShortcuts();
    expect(home.takePendingShortcutUrl()).toBeNull();
    expect(() => home.addShortcutListener(() => {}).remove()).not.toThrow();
  });

  it("does nothing for the functions Android's module lacks", () => {
    const setShortcutItems = vi.fn();
    nativeModule = { setShortcutItems, addListener: () => ({ remove() {} }) };
    home.setWidgetSnapshot(snapshot);
    home.refreshSiriShortcuts();
    home.setShortcutItems([item]);
    expect(home.takePendingShortcutUrl()).toBeNull();
    expect(setShortcutItems).toHaveBeenCalledWith([item]);
  });

  it("hands iOS the snapshot as JSON and a quick action's link to the listener", async () => {
    const remove = vi.fn();
    let emit: (event: { url: string }) => void = () => {};
    nativeModule = {
      setWidgetSnapshot: vi.fn(),
      setShortcutItems: vi.fn(() => Promise.reject(new Error("no window"))),
      takePendingShortcutUrl: () => "app://dozo-waiting",
      refreshSiriShortcuts: vi.fn(),
      addListener: (_event: string, listener: typeof emit) => {
        emit = listener;
        return { remove };
      },
    };
    home.setWidgetSnapshot(snapshot);
    expect(nativeModule.setWidgetSnapshot).toHaveBeenCalledWith(JSON.stringify(snapshot));
    home.setShortcutItems([item]);
    await Promise.resolve();
    home.refreshSiriShortcuts();
    expect(nativeModule.refreshSiriShortcuts).toHaveBeenCalled();
    expect(home.takePendingShortcutUrl()).toBe("app://dozo-waiting");
    const opened: string[] = [];
    const subscription = home.addShortcutListener((url) => opened.push(url));
    emit({ url: "app://dozo-new-chat" });
    subscription.remove();
    expect(opened).toEqual(["app://dozo-new-chat"]);
    expect(remove).toHaveBeenCalled();
  });
});

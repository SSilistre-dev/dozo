// @vitest-environment jsdom
import { flush } from "@rakazo/core/test-async";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  signedIn: true as boolean | undefined,
  foreground: true,
  work: undefined as { approvals: { count: number }; unreadChats: number } | undefined,
  workEnabled: undefined as boolean | undefined,
  refetch: vi.fn(),
  rpc: vi.fn(),
  roster: { read: (() => undefined) as () => unknown, enabled: false },
  pending: null as string | null,
  shortcut: (_url: string) => {},
  lock: undefined as unknown,
  openURL: vi.fn(),
  home: {
    setWidgetSnapshot: vi.fn(),
    setShortcutItems: vi.fn(),
    refreshSiriShortcuts: vi.fn(),
    takePendingShortcutUrl: vi.fn(),
    remove: vi.fn(),
  },
}));

vi.mock("expo-linking", () => ({
  createURL: (path: string) => `dozo://${path}`,
  openURL: api.openURL,
}));
vi.mock("../lib/dozo-home-screen-native", () => ({
  setWidgetSnapshot: api.home.setWidgetSnapshot,
  setShortcutItems: api.home.setShortcutItems,
  refreshSiriShortcuts: api.home.refreshSiriShortcuts,
  takePendingShortcutUrl: api.home.takePendingShortcutUrl,
  addShortcutListener: (listener: (url: string) => void) => {
    api.shortcut = listener;
    return { remove: api.home.remove };
  },
}));
vi.mock("../lib/dozo-signed-in", () => ({ useSignedIn: () => api.signedIn }));
vi.mock("../lib/dozo-waiting-work", () => ({
  useDozoWaitingWork: (enabled: boolean) => {
    api.workEnabled = enabled;
    return { data: api.work, refetch: api.refetch };
  },
}));
vi.mock("../lib/platform/app-foreground", () => ({ useAppForeground: () => api.foreground }));
vi.mock("../lib/api/roster-signals", () => ({
  useRosterSignals: (read: () => unknown, enabled: boolean) => {
    api.roster = { read, enabled };
  },
}));
vi.mock("../lib/query/query", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  return {
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    rpcQuery: (proc: string) => ({ queryKey: [proc], queryFn: () => api.rpc(proc) }),
  };
});
vi.mock("../lib/dozo-trust-bot", () => ({ DozoTrustBotHost: () => null }));
vi.mock("./dozo-app-lock", () => ({
  DozoAppLock: (props: unknown) => {
    api.lock = props;
    return null;
  },
}));

import { queryClient } from "../lib/query/query";
import { DozoRoot } from "./dozo-root";

let root: Root;
const show = async (ready = true) => {
  await act(async () => root.render(<DozoRoot ready={ready} />));
  await act(() => flush());
};
const snapshot = () => api.home.setWidgetSnapshot.mock.lastCall?.[0];
const shortcuts = () => api.home.setShortcutItems.mock.lastCall?.[0];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.signedIn = true;
  api.foreground = true;
  api.work = { approvals: { count: 2 }, unreadChats: 3 };
  api.workEnabled = undefined;
  api.pending = null;
  api.lock = undefined;
  api.roster = { read: () => undefined, enabled: false };
  for (const mock of [api.refetch, api.rpc, api.openURL, ...Object.values(api.home)])
    mock.mockReset();
  api.rpc.mockResolvedValue([{ id: "b1", name: "Ada" }]);
  api.openURL.mockResolvedValue(true);
  api.home.takePendingShortcutUrl.mockImplementation(() => api.pending);
  queryClient.clear();
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
});

it("shows the signed-in counts on the widget, and the approvals count on its quick action", async () => {
  await show();
  expect(api.workEnabled).toBe(true);
  expect(api.lock).toEqual({ ready: true, signedIn: true });
  expect(snapshot()).toEqual({
    signedIn: true,
    approvals: 2,
    unreadChats: 3,
    approvalsUrl: "dozo://dozo-waiting",
    inboxUrl: "dozo:///",
  });
  expect(shortcuts()).toEqual([
    { id: "new-chat", title: "New chat", url: "dozo://dozo-new-chat", icon: "compose" },
    {
      id: "approvals",
      title: "Waiting approvals",
      subtitle: "2",
      url: "dozo://dozo-waiting",
      icon: "approval",
    },
  ]);

  api.work = { approvals: { count: 0 }, unreadChats: 1 };
  await show();
  expect(snapshot()).toMatchObject({ signedIn: true, approvals: 0, unreadChats: 1 });
  expect(shortcuts()?.[1]).not.toHaveProperty("subtitle");
});

it("sets nothing until the session settles and the first read answers", async () => {
  api.signedIn = undefined;
  await show();
  api.signedIn = true;
  await show(false);
  expect(api.workEnabled).toBe(false);
  api.work = undefined;
  await show();
  expect(api.home.setWidgetSnapshot).not.toHaveBeenCalled();
  expect(api.home.setShortcutItems).not.toHaveBeenCalled();
});

it("tells the widget the person is signed out, with no counts and no bots read", async () => {
  api.signedIn = false;
  await show();
  expect(api.workEnabled).toBe(false);
  expect(snapshot()).toMatchObject({ signedIn: false, approvals: 0, unreadChats: 0 });
  expect(shortcuts()?.[1]).not.toHaveProperty("subtitle");
  expect(api.rpc).not.toHaveBeenCalled();
  expect(api.roster.enabled).toBe(false);
  expect(api.home.refreshSiriShortcuts).not.toHaveBeenCalled();
});

it("refreshes the Siri shortcuts when the bots change, not on every render", async () => {
  await show();
  expect(api.rpc).toHaveBeenCalledWith("bots/list");
  expect(api.roster.enabled).toBe(true);
  expect(api.home.refreshSiriShortcuts).toHaveBeenCalledTimes(1);
  await show();
  expect(api.home.refreshSiriShortcuts).toHaveBeenCalledTimes(1);

  api.rpc.mockResolvedValue([
    { id: "b1", name: "Ada" },
    { id: "b2", name: "Bo" },
  ]);
  await act(async () => {
    await api.roster.read();
  });
  await act(() => flush());
  expect(api.rpc).toHaveBeenCalledTimes(2);
  expect(api.home.refreshSiriShortcuts).toHaveBeenCalledTimes(2);
});

it("re-reads the counts when the app leaves the screen while signed in", async () => {
  await show();
  expect(api.refetch).not.toHaveBeenCalled();
  api.foreground = false;
  await show();
  expect(api.refetch).toHaveBeenCalledTimes(1);

  api.refetch.mockReset();
  api.signedIn = false;
  await show();
  expect(api.refetch).not.toHaveBeenCalled();
});

it("opens a pending quick action and each later one, once the app is ready", async () => {
  api.pending = "dozo://dozo-waiting";
  await show(false);
  expect(api.home.takePendingShortcutUrl).not.toHaveBeenCalled();
  expect(api.openURL).not.toHaveBeenCalled();

  await show();
  expect(api.openURL).toHaveBeenCalledWith("dozo://dozo-waiting");
  api.shortcut("dozo://dozo-new-chat");
  expect(api.openURL).toHaveBeenLastCalledWith("dozo://dozo-new-chat");

  act(() => root.unmount());
  expect(api.home.remove).toHaveBeenCalled();
  root = createRoot(document.createElement("div"));
});

it("opens nothing on launch when no quick action is pending", async () => {
  await show();
  expect(api.home.takePendingShortcutUrl).toHaveBeenCalled();
  expect(api.openURL).not.toHaveBeenCalled();
});

// @vitest-environment jsdom
import { deferred, flush } from "@rakazo/core/test-async";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Work = {
  data?: { approvals: { count: number; items: unknown[] }; unreadChats: number };
  isError?: boolean;
  error?: unknown;
};

const api = vi.hoisted(() => ({
  work: {} as Work,
  workEnabled: undefined as boolean | undefined,
  title: undefined as string | undefined,
  params: {} as Record<string, string | undefined>,
  space: "s1" as string | null,
  select: vi.fn(),
  rpc: vi.fn(),
  started: [] as { botId: string; name: string; replace: boolean }[],
  startFails: false,
}));

vi.mock("react-native", () => ({
  ActivityIndicator: () => <p>loading</p>,
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  StyleSheet: { create: <T,>(styles: T) => styles },
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../components/settings/settings-group", () => ({
  SettingsGroup: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
  SettingsFooter: ({ children }: { children: string }) => <small>{children}</small>,
  SettingsRow: ({
    title,
    detail,
    onPress,
  }: {
    title: string;
    detail?: string;
    onPress: () => void;
  }) => (
    <button type="button" onClick={onPress}>
      {detail ? `${title} ${detail}` : title}
    </button>
  ),
}));
vi.mock("./layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("./native/native", () => ({
  native: { groupedPage: "page" },
  useThemedStyles: (create: () => unknown) => create(),
}));
vi.mock("./navigation/screen-header", () => ({
  useScreenHeader: (header: { title: string }) => {
    api.title = header.title;
  },
}));
vi.mock("./api/user-error", () => ({
  errorText: (_error: unknown, fallback: string) => fallback,
}));
vi.mock("./api/api", () => ({ selectedSpaceId: () => api.space }));
vi.mock("./spaces/organizations", () => ({ selectSpaceAcrossOrganizations: api.select }));
vi.mock("./dozo-waiting-work", () => ({
  useDozoWaitingWork: (enabled: boolean) => {
    api.workEnabled = enabled;
    return api.work;
  },
}));
vi.mock("./dozo-bot-chats", async () => {
  const { useState } = await import("react");
  return {
    // The real one creates the chat and replaces this screen with it; this one reports a refusal.
    useDozoNewChat: (botId: string, name: string, replace: boolean) => {
      const [error, setError] = useState<Error | null>(null);
      return {
        error,
        run: () => {
          api.started.push({ botId, name, replace });
          if (api.startFails) setError(new Error("refused"));
        },
      };
    },
  };
});
vi.mock("./query/query", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  return {
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    rpcQuery: (proc: string) => ({ queryKey: [proc], queryFn: () => api.rpc(proc) }),
  };
});

import { router, useLocalSearchParams } from "expo-router";
import DozoNewChat from "../app/dozo-new-chat";
import DozoWaiting from "../app/dozo-waiting";
import { waitingApprovalRoute } from "./dozo-waiting-route";
import { queryClient } from "./query/query";

const card = (runId: string, title: string, botName: string) => ({
  spaceId: "s1",
  botId: "b1",
  groupId: null,
  threadId: `t-${runId}`,
  chatId: null,
  runId,
  botName,
  title,
  createdAt: "2026-01-01T00:00:00.000Z",
});
const ada = { id: "b1", name: "Ada" };
const bo = { id: "b2", name: "Bo" };

let container: HTMLDivElement;
let root: Root;
const text = () => container.textContent ?? "";
const buttons = () => [...container.querySelectorAll("button")].map((b) => b.textContent);
async function show(node: ReactNode) {
  await act(async () => root.render(node));
  await act(() => flush());
}
async function press(name: string) {
  const found = [...container.querySelectorAll("button")].find((b) => b.textContent === name);
  if (!found) throw new Error(`no button ${name} in: ${text()}`);
  await act(async () => found.click());
  await act(() => flush());
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.work = {};
  api.workEnabled = undefined;
  api.title = undefined;
  api.params = {};
  api.space = "s1";
  api.started = [];
  api.startFails = false;
  api.select.mockReset();
  api.rpc.mockReset();
  api.rpc.mockResolvedValue([ada, bo]);
  vi.mocked(useLocalSearchParams).mockImplementation(() => api.params);
  queryClient.clear();
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
});

describe("waiting approvals", () => {
  it("lists the waiting cards and opens each in its chat", async () => {
    const first = card("r1", "Run a command", "Ada");
    const second = { ...card("r2", "Send an email", "Bo"), groupId: "g1" };
    api.work = { data: { approvals: { count: 2, items: [first, second] }, unreadChats: 0 } };
    await show(<DozoWaiting />);
    expect(api.title).toBe("Waiting approvals");
    expect(api.workEnabled).toBe(true);
    expect(buttons()).toEqual(["Run a command Ada", "Send an email Bo"]);
    await press("Send an email Bo");
    expect(vi.mocked(router.push)).toHaveBeenCalledWith(waitingApprovalRoute(second));
    await press("Run a command Ada");
    expect(vi.mocked(router.push)).toHaveBeenLastCalledWith(waitingApprovalRoute(first));
  });

  it("says nothing waits when the list is empty", async () => {
    api.work = { data: { approvals: { count: 0, items: [] }, unreadChats: 3 } };
    await show(<DozoWaiting />);
    expect(text()).toBe("Nothing waiting");
  });

  it("says the read failed only when there is nothing to show", async () => {
    api.work = { isError: true, error: new Error("offline") };
    await show(<DozoWaiting />);
    expect(text()).toBe("Could not load");

    api.work = {
      isError: true,
      error: new Error("offline"),
      data: { approvals: { count: 1, items: [card("r1", "Run a command", "Ada")] }, unreadChats: 0 },
    };
    await show(<DozoWaiting />);
    expect(buttons()).toEqual(["Run a command Ada"]);
  });

  it("shows an empty list while the first read is on its way", async () => {
    await show(<DozoWaiting />);
    expect(text()).toBe("");
    expect(container.querySelector("section")).not.toBeNull();
  });
});

describe("new chat", () => {
  it("starts the named bot's chat at once, in its place, when its Space is selected", async () => {
    api.params = { botId: "b2", spaceId: "s1" };
    await show(<DozoNewChat />);
    expect(api.title).toBe("New chat");
    expect(api.started).toEqual([expect.objectContaining({ botId: "b2", replace: true })]);
    expect(api.select).not.toHaveBeenCalled();
    expect(text()).toBe("loading");
  });

  it("lists the bots to pick from, and starts the picked one", async () => {
    await show(<DozoNewChat />);
    expect(api.rpc).toHaveBeenCalledWith("bots/list");
    expect(buttons()).toEqual(["Ada", "Bo"]);
    expect(api.started).toEqual([]);
    await press("Bo");
    expect(api.started).toEqual([{ botId: "b2", name: "Bo", replace: true }]);
  });

  it("goes straight into the only bot's chat", async () => {
    api.rpc.mockResolvedValue([ada]);
    await show(<DozoNewChat />);
    expect(api.started).toEqual([{ botId: "b1", name: "Ada", replace: true }]);
  });

  it("leaves out a private bot, which can have no new chat", async () => {
    api.rpc.mockResolvedValue([ada, { id: "b3", name: "Cy", conversationMode: "private" }]);
    await show(<DozoNewChat />);
    expect(api.started).toEqual([{ botId: "b1", name: "Ada", replace: true }]);
  });

  it("says there are no bots", async () => {
    api.rpc.mockResolvedValue([]);
    await show(<DozoNewChat />);
    expect(text()).toBe("No bots");
  });

  it("falls back to the list when the chat cannot start, and starts the next pick", async () => {
    api.params = { botId: "b2" };
    api.startFails = true;
    await show(<DozoNewChat />);
    expect(api.started).toHaveLength(1);
    expect(buttons()).toEqual(["Ada", "Bo"]);

    api.startFails = false;
    await press("Ada");
    expect(api.started.at(-1)).toEqual({ botId: "b1", name: "Ada", replace: true });
  });

  it("switches to the named Space before it reads that Space's bots", async () => {
    api.params = { spaceId: "s2" };
    const switched = deferred<boolean>();
    api.select.mockReturnValue(switched.promise);
    await show(<DozoNewChat />);
    expect(api.select).toHaveBeenCalledWith("s2");
    expect(text()).toBe("loading");
    expect(api.rpc).not.toHaveBeenCalled();

    api.space = "s2";
    await act(async () => switched.resolve(true));
    await act(() => flush());
    expect(buttons()).toEqual(["Ada", "Bo"]);
  });

  it("says so when the Space cannot be switched to", async () => {
    api.params = { botId: "b1", spaceId: "s2" };
    api.select.mockResolvedValue(false);
    await show(<DozoNewChat />);
    expect(text()).toBe("Could not switch spaces");
    expect(api.rpc).not.toHaveBeenCalled();
    expect(api.started).toEqual([]);
  });

  it("ignores a switch that finishes after the screen closed", async () => {
    api.params = { spaceId: "s2" };
    const switched = deferred<boolean>();
    api.select.mockReturnValue(switched.promise);
    await show(<DozoNewChat />);
    act(() => root.unmount());
    api.space = "s2";
    await act(async () => switched.resolve(true));
    expect(api.rpc).not.toHaveBeenCalled();
    root = createRoot(container);
  });
});

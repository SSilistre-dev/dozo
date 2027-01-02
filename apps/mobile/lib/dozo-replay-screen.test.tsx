// @vitest-environment jsdom
import { deferred, flush } from "@rakazo/core/test-async";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NativeActionButtonProps } from "./native/native-controls";

// Runs on the branded tree: the replay procedures exist once the brand rules apply.

const ui = vi.hoisted(() => ({
  rpc: vi.fn(),
  share: vi.fn(async () => ({ action: "sharedAction" })),
  header: undefined as { title?: string; action?: unknown } | undefined,
}));

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
    i18n: { date: (date: Date) => date.toISOString().slice(0, 10) },
  }),
}));
vi.mock("expo-image", () => ({
  Image: ({ source }: { source: { uri: string } }) => <img src={source.uri} alt="" />,
}));
vi.mock("react-native", () => ({
  ActivityIndicator: () => <p>loading</p>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Alert: { alert: vi.fn() },
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Share: { share: ui.share },
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: ({ children }: { children?: ReactNode }) => <p role="alert">{children}</p>,
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: vi.fn() }));
vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ messageId: "m-1" }),
  useFocusEffect: () => undefined,
}));
vi.mock("./platform/app-foreground", () => ({ useAppForeground: () => true }));
vi.mock("./appearance/appearance", () => ({ mobileTokens: () => ({ destructive: "red" }) }));
vi.mock("./native/native", () => ({
  useMobileTokens: () => ({ destructive: "red" }),
  native: { groupedPage: "grouped", fill: "fill", secondaryLabel: "label" },
  useThemedStyles: (create: () => unknown) => create(),
}));
vi.mock("./navigation/screen-header", () => ({
  useScreenHeader: (header: typeof ui.header) => {
    ui.header = header;
  },
}));
vi.mock("./layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("./api/user-error", () => ({
  errorText: (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback,
}));
vi.mock("./api/api-server", () => ({}));
vi.mock("./auth/api-auth", () => ({}));
vi.mock("./api/api-live", () => ({}));
vi.mock("./api/api", () => ({
  currentApiBase: () => "https://app.example.test",
  selectedSpaceId: () => "space",
  captureApiRequestContext: async () => ({
    apiBase: "https://app.example.test",
    sessionGeneration: 1,
    headers: { "x-rakazo-space-id": "space" },
  }),
  rpc: ui.rpc,
}));
vi.mock("./api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../components/native/native-action-button", () => ({
  NativeActionButton: ({ label, disabled, busy, onPress }: NativeActionButtonProps) => (
    <button type="button" disabled={disabled || busy} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../components/settings/settings-group", () => ({
  SettingsGroup: ({ children, footer }: { children?: ReactNode; footer?: string }) => (
    <ul>
      {children}
      {footer}
    </ul>
  ),
  SettingsRow: ({
    title,
    value,
    onPress,
  }: {
    title: string;
    value: string;
    onPress: () => void;
  }) => (
    <li>
      <button type="button" onClick={onPress}>
        {title} {value}
      </button>
    </li>
  ),
  SettingsSwitch: ({
    label,
    value,
    onChange,
  }: {
    label: string;
    value: boolean;
    onChange: (value: boolean) => void;
  }) => (
    <li>
      <label>
        <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
        {label}
      </label>
    </li>
  ),
}));

import { Alert } from "react-native";
import DozoReplay from "../app/dozo-replay";
import { queryClient } from "./query/query";

const steps = [
  { line: "Browser navigate · shop.example.com", frame: true, sensitive: false },
  { line: "Browser act", frame: false, sensitive: true },
  { line: "Screenshot", frame: true, sensitive: true },
];
const link = {
  id: "l-1",
  kind: "replay",
  targetId: "r-1",
  createdAt: "2026-11-20T10:00:00.000Z",
  expiresAt: "2026-11-27T10:00:00.000Z",
  revokedAt: null,
};

let root: Root;
let container: HTMLDivElement;
let preview: { steps: typeof steps; links: (typeof link)[] };

async function render() {
  await act(async () => root.render(<DozoReplay />));
  await act(() => flush());
}
const switches = () => [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
const createLink = () =>
  [...container.querySelectorAll("button")].find((button) => button.textContent === "Create link");
const click = (node: Element | undefined) =>
  act(async () => {
    (node as HTMLElement).click();
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient.clear();
  preview = { steps, links: [] };
  ui.rpc.mockReset().mockImplementation(async (path: string) => {
    if (path === "dozoReplays/preview") return preview;
    if (path === "dozoReplays/frame") return { frame: "data:image/png;base64,AA==" };
    if (path === "dozoReplays/publish") return { link, url: "https://app.example.test/s/token" };
    return { revoked: true };
  });
  ui.share.mockClear();
  ui.header = undefined;
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
});

it("reviews every step and screenshot, publishes what stays on, and offers the link to share", async () => {
  await render();
  await vi.waitFor(() => expect(switches()).toHaveLength(5));
  await vi.waitFor(() => expect(container.querySelectorAll("img")).toHaveLength(2));
  expect(ui.header?.title).toBe("Share replay");
  expect(ui.header?.action).toBeUndefined();
  // Three steps, then the two screenshots: the second one starts off after a sensitive step.
  expect(switches().map((box) => box.checked)).toEqual([true, true, true, true, false]);
  await click(switches()[1]);
  await click(switches()[4]);
  await click(createLink());
  await vi.waitFor(() =>
    expect(ui.share).toHaveBeenCalledWith({
      url: "https://app.example.test/s/token",
      message: "https://app.example.test/s/token",
    }),
  );
  expect(ui.rpc).toHaveBeenCalledWith(
    "dozoReplays/publish",
    { messageId: "m-1", omit: [1], frames: [0, 2] },
    expect.anything(),
  );
});

it("leaves a previously selected screenshot out when its step is removed", async () => {
  await render();
  await vi.waitFor(() => expect(switches()).toHaveLength(5));
  await click(switches()[0]);
  expect(switches().map((box) => box.checked)).toEqual([false, true, true, false]);
  await click(createLink());
  await vi.waitFor(() => expect(ui.share).toHaveBeenCalledTimes(1));
  expect(ui.rpc).toHaveBeenCalledWith(
    "dozoReplays/publish",
    { messageId: "m-1", omit: [0], frames: [] },
    expect.anything(),
  );
});

it("cannot publish with every step left out", async () => {
  preview = { steps: [steps[1]!], links: [] };
  await render();
  await vi.waitFor(() => expect(switches()).toHaveLength(1));
  await click(switches()[0]);
  expect(createLink()?.disabled).toBe(true);
  await click(createLink());
  expect(ui.rpc).not.toHaveBeenCalledWith(
    "dozoReplays/publish",
    expect.anything(),
    expect.anything(),
  );
});

it("blocks a second link until the first publish settles and lets the owner retry", async () => {
  await render();
  await vi.waitFor(() => expect(createLink()?.disabled).toBe(false));
  const pending = deferred<never>();
  ui.rpc.mockReturnValueOnce(pending.promise);
  await click(createLink());
  expect(createLink()?.disabled).toBe(true);
  await click(createLink());
  await act(async () => pending.reject(new Error("Try later")));
  await vi.waitFor(() => expect(createLink()?.disabled).toBe(false));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Try later");
  expect(ui.share).not.toHaveBeenCalled();
  await click(createLink());
  await vi.waitFor(() => expect(ui.share).toHaveBeenCalledTimes(1));
  expect(
    ui.rpc.mock.calls.filter(([procedure]) => procedure === "dozoReplays/publish"),
  ).toHaveLength(2);
});

it("revokes one of the reply's live links", async () => {
  preview = { steps, links: [link] };
  await render();
  const row = () =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Expires"));
  await vi.waitFor(() => expect(row()?.textContent).toBe("Expires 2026-11-27 Revoke"));
  await click(row());
  expect(ui.rpc).not.toHaveBeenCalledWith(
    "dozoShareLinks/revoke",
    expect.anything(),
    expect.anything(),
  );
  const [title, , actions] = vi.mocked(Alert.alert).mock.calls.at(-1) as [
    string,
    unknown,
    { text: string; style?: string; onPress?: () => void }[],
  ];
  expect(title).toBe("Revoke link?");
  expect(actions.map((a) => [a.text, a.style])).toEqual([
    ["Cancel", "cancel"],
    ["Remove", "destructive"],
  ]);
  await act(async () => actions[1]?.onPress?.());
  await vi.waitFor(() =>
    expect(ui.rpc).toHaveBeenCalledWith("dozoShareLinks/revoke", { id: "l-1" }, expect.anything()),
  );
});

it("says why a reply cannot be shared", async () => {
  ui.rpc.mockRejectedValue(new Error("Only a finished reply can be shared"));
  await render();
  await vi.waitFor(() =>
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Only a finished reply can be shared",
    ),
  );
  expect(createLink()).toBeUndefined();
});

it("says so when a revoke fails, and why a publish failed", async () => {
  preview = { steps, links: [link] };
  ui.rpc.mockImplementation(async (path: string) => {
    if (path === "dozoReplays/preview") return preview;
    throw new Error(path === "dozoReplays/publish" ? "Too many links" : "No");
  });
  await render();
  const row = () =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Expires"));
  await vi.waitFor(() => expect(row()).toBeDefined());
  await click(row());
  const confirm = vi.mocked(Alert.alert).mock.calls.at(-1)?.[2]?.[1];
  await act(async () => confirm?.onPress?.());
  await vi.waitFor(() => expect(Alert.alert).toHaveBeenCalledWith("No"));
  await click(createLink());
  await vi.waitFor(() => expect(container.textContent).toContain("Too many links"));
});

// @vitest-environment jsdom

import { flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const ui = vi.hoisted(() => ({
  list: vi.fn(),
  open: vi.fn(),
  openUrl: vi.fn(),
  alert: vi.fn(),
  roster: [] as Array<() => unknown>,
  client: null as unknown as QueryClient,
}));

vi.mock("react-native", () => ({
  Alert: { alert: ui.alert },
  StyleSheet: { create: <T,>(styles: T) => styles },
  View: ({
    children,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
  }) => <span data-label={accessibilityLabel}>{children}</span>,
}));
vi.mock("@expo/ui/community/menu", () => ({
  MenuView: ({
    children,
    actions,
    onPressAction,
  }: {
    children: ReactNode;
    actions: { id: string; title: string }[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => (
    <div>
      {children}
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          onClick={() => onPressAction({ nativeEvent: { event: action.id } })}
        >
          {action.title}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("./native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../lib/native/native", () => ({ useResolvedAppearance: () => "dark" }));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
  }),
}));
vi.mock("../lib/platform/open-url", () => ({ openExternalUrl: ui.openUrl }));
vi.mock("../lib/api/roster-signals", () => ({
  useRosterSignals: (read: () => unknown, enabled: boolean) => {
    if (enabled) ui.roster.push(read);
  },
}));
vi.mock("../lib/query/query", () => ({
  get queryClient() {
    return ui.client;
  },
  rpcQuery: (path: string, input: { botId: string }) => ({
    queryKey: [path, input],
    queryFn: () => ui.list(input),
  }),
  // A save that runs at once and reports what it did, as the real one does after its call.
  useSave: (options: {
    save: (input: number, send: unknown) => Promise<unknown>;
    onFailed?: (error: Error, input: number) => void;
  }) => ({
    pending: false,
    run: (input: number) =>
      options.save(input, ui.open).then(undefined, (error) => options.onFailed?.(error, input)),
  }),
}));

import { useDozoPortPreviewMenu } from "./dozo-port-preview-menu";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let menu: ReturnType<typeof useDozoPortPreviewMenu> | undefined;

function Probe({ botId, running }: { botId?: string; running: boolean }) {
  menu = useDozoPortPreviewMenu(botId, running);
  return menu ? (
    <menu.Fallback label={menu.label} items={menu.items} onSelect={menu.onSelect} />
  ) : null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  ui.client = new QueryClient();
  ui.roster = [];
  menu = undefined;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function draw(props: { botId?: string; running: boolean }) {
  await act(async () => root.render(<Probe {...props} />));
  await act(async () => flush());
}

it("gives the header a menu of the open ports, each opened in the system browser", async () => {
  ui.list.mockResolvedValue({ ports: [3000, 5173] });
  ui.open.mockResolvedValue({ url: "https://abc.preview.example.com/__dozo/enter?g=1" });
  await draw({ botId: "bot-1", running: true });
  expect(menu).toMatchObject({
    kind: "menu",
    label: "Open a port",
    symbol: "arrow.up.right.square",
  });
  expect(menu?.items).toEqual([
    { id: "3000", label: "Open port 3000" },
    { id: "5173", label: "Open port 5173" },
  ]);
  expect(container.querySelector('[data-label="Open a port"]')).not.toBeNull();
  await act(async () => [...container.querySelectorAll("button")][1]!.click());
  expect(ui.open).toHaveBeenCalledWith("dozoPortPreview/open", { botId: "bot-1", port: 5173 });
  expect(ui.openUrl).toHaveBeenCalledWith("https://abc.preview.example.com/__dozo/enter?g=1");
});

it("puts nothing in the header while no port is open, and reads nothing while the computer is off", async () => {
  ui.list.mockResolvedValue({ ports: [] });
  await draw({ botId: "bot-1", running: true });
  expect(menu).toBeNull();
  ui.list.mockClear();
  await draw({ botId: "bot-1", running: false });
  expect(ui.list).not.toHaveBeenCalled();
  expect(menu).toBeNull();
  await draw({ running: true });
  expect(ui.list).not.toHaveBeenCalled();
});

it("says so when the address cannot be had", async () => {
  ui.list.mockResolvedValue({ ports: [3000] });
  ui.open.mockResolvedValueOnce({ url: null }).mockRejectedValueOnce(new Error("offline"));
  await draw({ botId: "bot-1", running: true });
  await act(async () => menu?.onSelect("3000"));
  await act(async () => menu?.onSelect("3000"));
  expect(ui.alert).toHaveBeenCalledTimes(2);
  expect(ui.alert).toHaveBeenCalledWith("Could not open port 3000");
  expect(ui.openUrl).not.toHaveBeenCalled();
});

it("reads the ports again on the roster signal", async () => {
  ui.list.mockResolvedValueOnce({ ports: [] }).mockResolvedValue({ ports: [8080] });
  await draw({ botId: "bot-1", running: true });
  expect(menu).toBeNull();
  await act(async () => {
    await ui.roster.at(-1)?.();
  });
  await act(async () => flush());
  expect(menu?.items).toEqual([{ id: "8080", label: "Open port 8080" }]);
});

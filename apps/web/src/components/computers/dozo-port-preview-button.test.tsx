// @vitest-environment jsdom

import { flush } from "@rakazo/core/test-async";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dozoRosterChanged } from "../../lib/dozo-stream-changed";
import type * as Query from "../../lib/query/query";
import { createQueryRoot as createRoot } from "../../lib/query/query-root.test-support";

const api = vi.hoisted(() => ({ list: vi.fn(), open: vi.fn(), toast: vi.fn() }));

vi.mock("../../lib/query/rpc", () => {
  const rpc = { dozoPortPreview: { open: api.open } };
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});
vi.mock("../../lib/query/query", async (importOriginal) => ({
  ...(await importOriginal<typeof Query>()),
  useSpaceQueries: () => ({
    dozoPortPreview: {
      list: {
        queryOptions: ({ input }: { input: { botId: string } }) => ({
          queryKey: [["dozoPortPreview", "list"], { input, type: "query" }],
          queryFn: () => api.list(input),
        }),
      },
    },
  }),
}));
vi.mock("../../lib/dozo-error-text", () => ({ toastError: api.toast }));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
  }),
}));
vi.mock("@rakazo/ui-web", () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type="button" {...props} />
  ),
  DropdownMenu: ({ children }: { children: ReactNode }) => <div data-menu="">{children}</div>,
  DropdownMenuTrigger: ({ render, children }: { render: ReactElement; children: ReactNode }) => (
    <div data-trigger="">
      {render}
      {children}
    </div>
  ),
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div role="menu">{children}</div>,
  DropdownMenuItem: ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
    <button type="button" role="menuitem" onClick={onClick}>
      {children}
    </button>
  ),
}));
vi.mock("../IconTooltip", () => ({
  IconTooltip: ({ children }: { children: ReactNode }) => children,
}));

import { DozoPortPreviewButton } from "./dozo-port-preview-button";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let tab: { opener: unknown; location: { href: string }; close: ReturnType<typeof vi.fn> };
let windowOpen: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  tab = { opener: window, location: { href: "about:blank" }, close: vi.fn() };
  windowOpen = vi.fn(() => tab);
  vi.stubGlobal("open", windowOpen);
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

async function show(running = true) {
  await act(async () => root.render(<DozoPortPreviewButton botId="bot-1" running={running} />));
  await act(async () => flush());
}
const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

it("shows one icon for a single port and opens it in a new tab the click itself opened", async () => {
  api.list.mockResolvedValue({ ports: [3000] });
  api.open.mockResolvedValue({ url: "https://abc.preview.example.com/__dozo/enter?g=grant" });
  await show();
  expect(api.list).toHaveBeenCalledWith({ botId: "bot-1" });
  await act(async () => button("Open port 3000")!.click());
  expect(windowOpen).toHaveBeenCalledWith("about:blank", "_blank");
  expect(tab.opener).toBeNull();
  expect(api.open).toHaveBeenCalledExactlyOnceWith({ botId: "bot-1", port: 3000 });
  expect(tab.location.href).toBe("https://abc.preview.example.com/__dozo/enter?g=grant");
});

it("offers a menu when the bot opened several ports", async () => {
  api.list.mockResolvedValue({ ports: [3000, 5173] });
  api.open.mockResolvedValue({ url: "https://x.example/__dozo/enter?g=1" });
  await show();
  expect(button("Open a port")).not.toBeNull();
  const items = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  expect(items.map((item) => item.textContent)).toEqual(["Open port 3000", "Open port 5173"]);
  await act(async () => items[1]!.click());
  expect(api.open).toHaveBeenCalledWith({ botId: "bot-1", port: 5173 });
});

it("shows nothing while no port is open, and reads nothing while the computer is not running", async () => {
  api.list.mockResolvedValue({ ports: [] });
  await show();
  expect(container.querySelector("button")).toBeNull();
  await act(async () => root.unmount());
  root = createRoot(container);
  api.list.mockClear();
  await show(false);
  expect(api.list).not.toHaveBeenCalled();
  expect(container.querySelector("button")).toBeNull();
});

it("closes the tab and says so when the address cannot be had", async () => {
  api.list.mockResolvedValue({ ports: [3000] });
  api.open.mockResolvedValue({ url: null });
  await show();
  await act(async () => button("Open port 3000")!.click());
  expect(tab.close).toHaveBeenCalled();
  expect(api.toast).toHaveBeenCalledWith("Could not open port 3000", expect.any(Error));
});

it("opens the address itself where the browser gave no tab", async () => {
  windowOpen.mockReturnValueOnce(null);
  api.list.mockResolvedValue({ ports: [3000] });
  api.open.mockResolvedValue({ url: "https://x.example/__dozo/enter?g=1" });
  await show();
  await act(async () => button("Open port 3000")!.click());
  expect(windowOpen).toHaveBeenLastCalledWith(
    "https://x.example/__dozo/enter?g=1",
    "_blank",
    "noopener,noreferrer",
  );
});

it("reads the ports again on the roster signal, which the bot's tool call sends", async () => {
  api.list.mockResolvedValueOnce({ ports: [] }).mockResolvedValue({ ports: [8080] });
  await show();
  expect(container.querySelector("button")).toBeNull();
  await act(async () => dozoRosterChanged(root.queryClient));
  await act(async () => flush());
  expect(button("Open port 8080")).not.toBeNull();
});

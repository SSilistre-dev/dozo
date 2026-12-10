// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  read: vi.fn(),
  signal: undefined as (() => unknown) | undefined,
  enabled: [] as boolean[],
  focus: undefined as (() => void) | undefined,
}));

vi.mock("expo-router", () => ({
  useFocusEffect: (effect: () => void) => {
    state.focus = effect;
  },
}));
vi.mock("./platform/app-foreground", () => ({ useAppForeground: () => true }));

vi.mock("react-native", () => ({
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
  Image: ({
    source,
    accessibilityLabel,
  }: {
    source: { uri?: string };
    accessibilityLabel?: string;
  }) => <img src={source.uri} alt={accessibilityLabel} />,
}));
vi.mock("./native/native", () => ({
  native: { separator: "separator" },
  useThemedStyles: <T,>(factory: () => T) => factory(),
}));
vi.mock("./query/query", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  return {
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    rpcQuery: (proc: string) => ({
      queryKey: ["server", "space", proc, {}],
      queryFn: () => state.read(proc),
    }),
  };
});
vi.mock("./api/roster-signals", () => ({
  useRosterSignals: (read: () => unknown, enabled: boolean) => {
    state.signal = read;
    state.enabled.push(enabled);
  },
}));

import { DozoOrganizationLogo } from "./dozo-organization-mark";
import { queryClient } from "./query/query";

const LOGO = "data:image/webp;base64,UklGRg==";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function Row() {
  return <DozoOrganizationLogo fallback={<i>building</i>} />;
}

const render = (node: ReactNode) => act(async () => root.render(node));
const logo = () => container.querySelector("img");

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  queryClient.clear();
  state.read.mockReset();
  state.signal = undefined;
  state.enabled = [];
  state.focus = undefined;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("keeps the row's own symbol while the organization has no logo", async () => {
  state.read.mockResolvedValue({ name: "Acme", logo: null });
  await render(<Row />);
  await vi.waitFor(() => expect(state.read).toHaveBeenCalledWith("dozoOrganizationLogo/mark"));
  expect(container.textContent).toBe("building");
  expect(logo()).toBeNull();
});

it("shows the logo, named for the organization, in place of the symbol", async () => {
  state.read.mockResolvedValue({ name: "Acme", logo: LOGO });
  await render(<Row />);
  await vi.waitFor(() => expect(logo()?.getAttribute("src")).toBe(LOGO));
  expect(logo()?.getAttribute("alt")).toBe("Acme");
  expect(container.textContent).toBe("");
});

it("reads it again on the roster signal a change sends", async () => {
  state.read.mockResolvedValue({ name: "Acme", logo: null });
  await render(<Row />);
  await vi.waitFor(() => expect(state.read).toHaveBeenCalledTimes(1));
  expect(state.enabled).toContain(true);
  state.read.mockResolvedValue({ name: "Acme", logo: LOGO });
  await act(async () => {
    await state.signal?.();
  });
  await vi.waitFor(() => expect(logo()?.getAttribute("src")).toBe(LOGO));
});

it("reads it again when the screen comes back into focus", async () => {
  state.read.mockResolvedValue({ name: "Acme", logo: null });
  await render(<Row />);
  await vi.waitFor(() => expect(state.read).toHaveBeenCalledTimes(1));
  state.read.mockResolvedValue({ name: "Acme", logo: LOGO });
  await act(async () => state.focus?.());
  await vi.waitFor(() => expect(logo()?.getAttribute("src")).toBe(LOGO));
});

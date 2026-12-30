// @vitest-environment jsdom
import { deferred } from "@rakazo/core/test-async";
import type { ComponentProps, ReactNode } from "react";
import { act, Component } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.hoisted(() => window.history.replaceState(null, "", "/sign-in"));

type Session = {
  data: { user: { id: string } } | null;
  isPending: boolean;
  error: { status?: number } | null;
};
const parts = vi.hoisted(() => ({
  session: { data: null, isPending: false, error: null } as Session,
  useSession: vi.fn(),
  fullApp: vi.fn(),
  authPageBroken: false,
  identify: vi.fn(),
  setQueryUser: vi.fn(),
  marks: [] as string[],
}));
vi.mock("./lib/auth/auth", () => ({
  authClient: {
    useSession: () => {
      parts.useSession();
      return parts.session;
    },
  },
}));
vi.mock("./lib/platform/monitoring", () => ({ identifyMonitoringUser: parts.identify }));
vi.mock("./lib/query/query", () => ({ setQueryUser: parts.setQueryUser }));
vi.mock("./lib/platform/performance", () => ({
  markOnce: (name: string) => parts.marks.push(name),
  markAfterPaint: (name: string) => parts.marks.push(`${name} after paint`),
}));
vi.mock("./components/PageLoading", () => ({
  PageLoading: (props: ComponentProps<"p">) => <p {...props}>loading</p>,
}));
vi.mock("./components/ErrorBoundary", () => ({
  ErrorBoundary: class extends Component<{ children: ReactNode; fallback: ReactNode }> {
    override state = { failed: false };
    static getDerivedStateFromError() {
      return { failed: true };
    }
    override render() {
      return this.state.failed ? this.props.fallback : this.props.children;
    }
  },
}));
vi.mock("./pages/dozo-auth", () => ({
  AuthPage: ({ mode }: { mode: string }) => {
    if (parts.authPageBroken) throw new Error("auth page failed");
    return <p>auth {mode}</p>;
  },
}));
vi.mock("./dozo-app-stage-contracts", () => ({}));
vi.mock("./dozo-app-stage-markdown", () => ({}));
const fullAppReady = deferred();
vi.mock("./dozo-full-app", () => {
  parts.fullApp();
  fullAppReady.resolve();
  return { default: () => <p>full app</p> };
});

import { App } from "./dozo-app";

let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
  parts.session = { data: null, isPending: false, error: null };
  parts.authPageBroken = false;
});
afterEach(() => {
  act(() => root.unmount());
  vi.clearAllMocks();
  parts.marks.length = 0;
  vi.unstubAllGlobals();
});

const show = (path: string) =>
  act(async () =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>,
    ),
  );
const text = () => container.textContent;

it("shows a signed-out visitor the auth page without loading the app", async () => {
  await show("/sign-in");
  await vi.waitFor(() => expect(text()).toBe("auth in"));
  expect(container.querySelector("[data-rakazo-app-state=ready]")).not.toBeNull();
  expect(parts.fullApp).not.toHaveBeenCalled();
  expect(parts.identify).toHaveBeenCalledWith(false);
  expect(parts.setQueryUser).toHaveBeenCalledExactlyOnceWith(null);
  expect(parts.marks).toEqual([
    "rk:renderer:session-committed",
    "rk:renderer:session-painted after paint",
  ]);
});

it.each([
  ["/sign-up/email", "auth up"],
  ["/forgot-password", "auth forgot"],
])("gives %s the mode the app gives it", async (path, shown) => {
  await show(path);
  await vi.waitFor(() => expect(text()).toBe(shown));
});

it("waits for the session answer, and keeps the page across a later refetch", async () => {
  parts.session = { data: null, isPending: true, error: null };
  await show("/sign-in");
  expect(text()).toBe("loading");
  expect(container.querySelector("[data-rakazo-app-state=session-pending]")).not.toBeNull();
  expect(parts.marks).toEqual([]);
  expect(parts.setQueryUser).not.toHaveBeenCalled();
  parts.session = { data: null, isPending: false, error: null };
  await show("/sign-in");
  await vi.waitFor(() => expect(text()).toBe("auth in"));
  parts.session = { data: null, isPending: true, error: null };
  await show("/sign-in");
  expect(text()).toBe("auth in");
  expect(parts.setQueryUser).toHaveBeenCalledExactlyOnceWith(null);
});

it.each([
  ["someone signed in", { data: { user: { id: "u" } }, isPending: false, error: null }],
  ["a session that cannot be read", { data: null, isPending: false, error: { status: 500 } }],
])("starts the whole app for %s", async (_name, session) => {
  parts.session = session;
  await show("/sign-in");
  await act(() => fullAppReady.promise);
  await vi.waitFor(() => expect(text()).toBe("full app"));
  expect(parts.identify).not.toHaveBeenCalled();
  expect(parts.setQueryUser).not.toHaveBeenCalled();
});

it("keeps a warm sign-in module behind the session gate for a returning account", async () => {
  const route = "/sign-in?next=%2Fapp%2Fbot";
  await import("./pages/dozo-auth");
  parts.session = { data: null, isPending: true, error: null };
  await show(route);
  expect(text()).toBe("loading");
  expect(container.querySelector("[data-rakazo-app-state=session-pending]")).not.toBeNull();
  parts.session = { data: { user: { id: "returning" } }, isPending: false, error: null };
  await show(route);
  await act(() => fullAppReady.promise);
  await vi.waitFor(() => expect(text()).toBe("full app"));
  expect(parts.setQueryUser).not.toHaveBeenCalled();
  expect(parts.identify).not.toHaveBeenCalled();
});

it("starts the whole app, and reads no session itself, at any other address", async () => {
  await show("/app");
  await vi.waitFor(() => expect(text()).toBe("full app"));
  expect(parts.useSession).not.toHaveBeenCalled();
});

it("starts the whole app when the auth page fails", async () => {
  parts.authPageBroken = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
  await show("/sign-in");
  await vi.waitFor(() => expect(text()).toBe("full app"));
});

it("starts loading the app at once on a page that is not an auth page", async () => {
  window.history.replaceState(null, "", "/app");
  vi.resetModules();
  const loaded = vi.fn();
  vi.doMock("./dozo-full-app", () => {
    loaded();
    return { default: () => <p>full app</p> };
  });
  await import("./dozo-app");
  await vi.waitFor(() => expect(loaded).toHaveBeenCalledTimes(1));
  vi.doUnmock("./dozo-full-app");
  window.history.replaceState(null, "", "/sign-in");
});

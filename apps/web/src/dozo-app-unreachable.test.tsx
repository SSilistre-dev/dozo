// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";

vi.hoisted(() => window.history.replaceState(null, "", "/sign-in"));

const parts = vi.hoisted(() => ({ fullApp: vi.fn(), setQueryUser: vi.fn() }));
vi.mock("./lib/query/query", () => ({ setQueryUser: parts.setQueryUser }));
vi.mock("./lib/auth/auth", () => ({
  authClient: { useSession: () => ({ data: null, isPending: false, error: null }) },
}));
vi.mock("./lib/platform/monitoring", () => ({ identifyMonitoringUser: vi.fn() }));
vi.mock("./lib/platform/performance", () => ({ markOnce: vi.fn(), markAfterPaint: vi.fn() }));
vi.mock("./components/PageLoading", () => ({ PageLoading: () => <p>loading</p> }));
vi.mock("./components/ErrorBoundary", () => ({
  ErrorBoundary: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./pages/dozo-auth", () => {
  throw new Error("the auth page's code did not load");
});
vi.mock("./dozo-full-app", () => {
  parts.fullApp();
  return { default: () => <p>full app</p> };
});

import { App } from "./dozo-app";

it("asks the boot shell for its retry when the auth page's code does not load", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const dozoBootUnreachable = vi.fn();
  Object.assign(window, { dozoBootUnreachable });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/sign-in"]}>
        <App />
      </MemoryRouter>,
    ),
  );
  await vi.waitFor(() => expect(dozoBootUnreachable).toHaveBeenCalledOnce());
  expect(parts.setQueryUser).toHaveBeenCalledExactlyOnceWith(null);
  expect(parts.fullApp).not.toHaveBeenCalled();
  act(() => root.unmount());
  Reflect.deleteProperty(window, "dozoBootUnreachable");
  vi.unstubAllGlobals();
});

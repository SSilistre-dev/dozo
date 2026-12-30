// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const loaded = vi.hoisted(() => ({ signedIn: vi.fn(), chat: vi.fn(), calls: vi.fn() }));
vi.mock("./dozo-signed-in", () => {
  loaded.signedIn();
  const frame =
    (name: string) =>
    ({ children }: { children?: ReactNode }) => (
      <div>
        {name}
        {children}
      </div>
    );
  return {
    SubscriptionGate: frame("gate"),
    AppRailLayout: frame("rail"),
  };
});
vi.mock("./dozo-shell", () => {
  loaded.chat();
  return { ShellPage: () => <p>shell</p> };
});
vi.mock("../components/call/CallLayout", () => {
  loaded.calls();
  return { CallLayout: () => <p>calls</p> };
});
vi.mock("./integrations/IntegrationSetup", () => ({
  IntegrationSetupPage: () => <p>integration setup</p>,
}));
vi.mock("./integrations/McpOAuthCallback", () => ({
  McpOAuthCallbackPage: () => <p>mcp callback</p>,
}));
vi.mock("./integrations/SlackInstallCallback", () => ({
  SlackInstallCallbackPage: () => <p>slack callback</p>,
}));
vi.mock("./settings/ComputerSignInCallback", () => ({
  ComputerSignInCallbackPage: () => <p>computer callback</p>,
}));
vi.mock("./SharedPage", () => ({ SharedPagePage: () => <p>shared page</p> }));

import {
  AppRailLayout,
  CallLayout,
  ComputerSignInCallbackPage,
  IntegrationSetupPage,
  McpOAuthCallbackPage,
  SharedPagePage,
  ShellPage,
  SlackInstallCallbackPage,
  SubscriptionGate,
} from "./dozo-shell-lazy";

let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("opens the native OAuth return and the shared page without loading chat or calls", async () => {
  await act(async () => root.render(<McpOAuthCallbackPage />));
  await vi.waitFor(() => expect(container.textContent).toBe("mcp callback"));
  await act(async () => root.render(<SharedPagePage />));
  await vi.waitFor(() => expect(container.textContent).toBe("shared page"));
  expect(loaded.signedIn).not.toHaveBeenCalled();
  expect(loaded.chat).not.toHaveBeenCalled();
  expect(loaded.calls).not.toHaveBeenCalled();
});

it("loads the signed-in app only when one of its routes renders, and passes children through", async () => {
  expect(loaded.signedIn).not.toHaveBeenCalled();
  await act(async () => root.render(<AppRailLayout apps={[]} />));
  await vi.waitFor(() => expect(container.textContent).toBe("rail"));
  expect(loaded.chat).not.toHaveBeenCalled();
  await act(async () =>
    root.render(
      <SubscriptionGate fallback={null}>
        <ShellPage />
      </SubscriptionGate>,
    ),
  );
  await vi.waitFor(() => expect(container.textContent).toBe("gateshell"));
  expect(loaded.signedIn).toHaveBeenCalledTimes(1);
  expect(loaded.chat).toHaveBeenCalledTimes(1);
  expect(loaded.calls).not.toHaveBeenCalled();
});

it("serves every lazy route", async () => {
  const pages = [
    [<CallLayout key="a" />, "calls"],
    [<AppRailLayout key="b" apps={[]} />, "rail"],
    [<IntegrationSetupPage key="d" />, "integration setup"],
    [<McpOAuthCallbackPage key="e" />, "mcp callback"],
    [<SlackInstallCallbackPage key="f" />, "slack callback"],
    [<ComputerSignInCallbackPage key="g" />, "computer callback"],
    [<SharedPagePage key="h" />, "shared page"],
  ] as const;
  for (const [element, text] of pages) {
    await act(async () => root.render(element));
    await vi.waitFor(() => expect(container.textContent).toBe(text));
  }
});

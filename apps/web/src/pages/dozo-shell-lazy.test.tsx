// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const loaded = vi.hoisted(() => ({ signedIn: vi.fn() }));
vi.mock("./dozo-signed-in", () => {
  loaded.signedIn();
  const page = (name: string) => () => <p>{name}</p>;
  const frame =
    (name: string) =>
    ({ children }: { children?: ReactNode }) => (
      <p>
        {name}
        {children}
      </p>
    );
  return {
    SubscriptionGate: frame("gate"),
    CallLayout: frame("calls"),
    AppRailLayout: frame("rail"),
    ShellPage: page("shell"),
    IntegrationCallbackPage: page("integration callback"),
    IntegrationSetupPage: page("integration setup"),
    McpOAuthCallbackPage: page("mcp callback"),
    SlackInstallCallbackPage: page("slack callback"),
    ComputerSignInCallbackPage: page("computer callback"),
  };
});
vi.mock("./SharedPage", () => ({ SharedPagePage: () => <p>shared page</p> }));

import {
  AppRailLayout,
  CallLayout,
  ComputerSignInCallbackPage,
  IntegrationCallbackPage,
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

it("loads the signed-in app only when one of its routes renders, and passes children through", async () => {
  expect(loaded.signedIn).not.toHaveBeenCalled();
  await act(async () =>
    root.render(
      <SubscriptionGate fallback={null}>
        <ShellPage />
      </SubscriptionGate>,
    ),
  );
  await vi.waitFor(() => expect(container.textContent).toBe("gateshell"));
  expect(loaded.signedIn).toHaveBeenCalledTimes(1);
});

it("serves every route of the signed-in chunk", async () => {
  const pages = [
    [<CallLayout key="a" />, "calls"],
    [<AppRailLayout key="b" enabled />, "rail"],
    [<IntegrationCallbackPage key="c" />, "integration callback"],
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

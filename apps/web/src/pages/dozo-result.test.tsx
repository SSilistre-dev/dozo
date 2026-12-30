// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray) => strings.join(""),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./dozo-email-link", () => ({
  LinkResult: ({
    title,
    detail,
    children,
  }: {
    title: ReactNode;
    detail?: string | null;
    children: ReactNode;
  }) => (
    <section>
      <h1>{title}</h1>
      {detail ? <p>{detail}</p> : null}
      {children}
    </section>
  ),
  OnwardLink: ({ to, children }: { to: string; children: ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));

import { CallbackResult, ConnectionFailed, McpOAuthResult, PageUnavailable } from "./dozo-result";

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

const show = (node: ReactNode) => act(() => root.render(node));
const link = () => container.querySelector("a");

it("a callback page says it may be closed and offers one way back", () => {
  show(<CallbackResult />);
  expect(container.querySelector("h1")?.textContent).toBe("You can close this window.");
  expect(container.querySelectorAll("a")).toHaveLength(1);
  expect(link()?.getAttribute("href")).toBe("/");
});

it("a checkout opened from the desktop app says how it ended", () => {
  for (const [checkout, title] of [
    ["success", "Checkout complete"],
    ["cancel", "Checkout canceled"],
  ] as const) {
    show(<CallbackResult checkout={checkout} />);
    expect(container.querySelector("h1")?.textContent).toBe(title);
    expect(container.querySelector("p")?.textContent).toBe("You can close this window.");
    expect(link()?.getAttribute("href")).toBe("/");
  }
});

it("the OAuth page gives the provider's reason under the failure heading", () => {
  show(<McpOAuthResult error="access_denied" done={false} />);
  expect(container.querySelector("h1")?.textContent).toBe("OAuth connection failed");
  expect(container.querySelector("p")?.textContent).toBe("access_denied");
  expect(link()?.getAttribute("href")).toBe("/app");
});

it("keeps the native return action as the only way forward when a browser redirect stalls", () => {
  const resume = vi.fn();
  show(
    <McpOAuthResult error={null} done={false}>
      <button type="button" onClick={resume}>
        Resume
      </button>
    </McpOAuthResult>,
  );
  expect(link()).toBeNull();
  container.querySelector("button")?.click();
  expect(resume).toHaveBeenCalledOnce();
});

it("the OAuth page names its other two states without a reason line", () => {
  show(<McpOAuthResult error={null} done />);
  expect(container.querySelector("h1")?.textContent).toBe("Connected");
  expect(container.querySelector("p")).toBeNull();
  show(<McpOAuthResult error={null} done={false} />);
  expect(container.querySelector("h1")?.textContent).toBe("Finishing MCP connection…");
});

it("a connected server keeps its heading when only the chat card could not be answered", () => {
  show(<McpOAuthResult error="The card is gone" done />);
  expect(container.querySelector("h1")?.textContent).toBe("Connected");
  expect(container.querySelector("p")?.textContent).toBe("The card is gone");
});

it("a failed connection returns to the settings it belongs to", () => {
  show(<ConnectionFailed settings="messaging" />);
  expect(container.querySelector("h1")?.textContent).toBe("Could not connect");
  expect(link()?.getAttribute("href")).toBe("/app?settings=messaging");
  show(<ConnectionFailed settings="computer" />);
  expect(link()?.getAttribute("href")).toBe("/app?settings=computer");
});

it("an unavailable shared page says why and opens the app", () => {
  show(<PageUnavailable />);
  expect(container.querySelector("h1")?.textContent).toBe("This page isn't available");
  expect(container.querySelector("p")?.textContent).toBe(
    "The owner may have turned off its link or deleted it.",
  );
  expect(link()?.getAttribute("href")).toBe("/");
});

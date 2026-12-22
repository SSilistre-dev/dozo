// @vitest-environment jsdom
import { deferred } from "@rakazo/core/test-async";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useCodeExchange } from "../lib/dozo-oauth-phase";
import { DozoOAuthConnecting } from "./dozo-oauth-connecting";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
}));

it("says it is connecting", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<DozoOAuthConnecting />));
  expect(container.textContent).toBe("Connecting…");
  act(() => root.unmount());
});

it("ends the exchange of the sign-in whose submit was rejected, never a newer one's", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let exchange!: ReturnType<typeof useCodeExchange>;
  function Harness() {
    exchange = useCodeExchange();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Harness />));
  const first = deferred();
  const second = deferred();
  let settled!: Promise<unknown>;
  await act(async () => {
    settled = Promise.allSettled([
      exchange.track("first", first.promise),
      exchange.track("second", second.promise),
    ]);
  });
  await act(async () => first.reject(new Error("bad code")));
  expect(exchange.loginId).toBe("second");
  await act(async () => second.reject(new Error("bad code")));
  await settled;
  expect(exchange.loginId).toBeNull();
  act(() => root.unmount());
});

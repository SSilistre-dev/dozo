// @vitest-environment jsdom

import { flush } from "@rakazo/core/test-async";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ me: vi.fn(), status: vi.fn() }));
vi.mock("../../lib/auth/auth-capabilities", () => ({
  fetchAuthCapabilities: async () => ({ billing: true }),
}));
vi.mock("../../lib/query/rpc", () => ({
  rpc: { me: api.me },
  createSpaceRpc: () => ({ billing: { status: api.status } }),
  selectedSpaceId: () => "space-1",
  SPACE_SELECTED_EVENT: "rakazo:space-selected",
}));
vi.mock("../../lib/bootstrap", () => ({ peekInitialBootstrap: () => undefined }));
vi.mock("../../pages/auth/Paywall", () => ({ PaywallPage: () => <p>paywall</p> }));

import { SubscriptionGate } from "./SubscriptionGate";

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

// Dozo relies on upstream's web gate (the desktop apps host it) to open without an answer.
it.each([
  ["Free", undefined, { access: true, funding: "byok", state: "none" }],
  ["an ended trial", undefined, { access: true, funding: "byok", state: "canceled" }],
  ["a billing request that fails", undefined, new Error("offline")],
  ["an account request that fails", new Error("offline"), undefined],
])("opens the app on %s", async (_case, me, status) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  if (me) api.me.mockRejectedValue(me);
  else api.me.mockResolvedValue({ billingEnabled: true, spaceId: "space-1" });
  if (status instanceof Error) api.status.mockRejectedValue(status);
  else api.status.mockResolvedValue(status);
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <SubscriptionGate fallback="loading">app</SubscriptionGate>
      </MemoryRouter>,
    ),
  );
  await act(() => flush());
  expect(container.textContent).toBe("app");
  await act(async () => root.unmount());
});

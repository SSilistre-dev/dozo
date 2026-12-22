// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { deferred } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Runs on the branded tree, where the rules that ask billing and offer Later have applied.
const billing = vi.hoisted(() => ({
  status: { canManage: true, creditPurchasesEnabled: true, balanceUsd: 5 },
}));
vi.mock("../../components/billing/SubscriptionGate", () => ({ useBilling: () => billing }));
vi.mock("../dozo-local-models", () => ({ DozoLocalModels: () => null }));
vi.mock("../../lib/query/rpc", () => {
  const rpc = {
    analytics: { starterCreditRecovery: vi.fn(async () => ({ attempt: null })) },
    onboarding: { firstBot: vi.fn() },
    billing: { status: vi.fn(async () => billing.status) },
    me: vi.fn(async () => ({
      needsModel: false,
      starterCredits: true,
      needsSignupSurvey: false,
      billingEnabled: true,
    })),
    models: {
      list: vi.fn(async () => [
        { provider: "openai", providerName: "OpenAI", id: "gpt-test", label: "GPT test" },
      ]),
    },
  };
  return { selectedSpaceId: () => null, rpc, createSpaceRpc: () => rpc, rpcForSpace: () => rpc };
});

import { rpc } from "../../lib/query/rpc";
import { OnboardingPage } from "./Onboarding";

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(null)),
  );
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it.each([
  ["offers starter credits while credits are on sale", true],
  ["offers no starter credits while credits are not on sale", false],
])("%s, with a way past the step either way", async (_name, onSale) => {
  billing.status.creditPurchasesEnabled = onSale;
  vi.mocked(rpc.onboarding.firstBot).mockClear();
  vi.mocked(rpc.onboarding.firstBot).mockReturnValueOnce(deferred<{ botId: string }>().promise);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={["/onboarding"]}>
          <Routes>
            <Route path="/onboarding/:step?" element={<OnboardingPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  const buttons = () => [...host.querySelectorAll("button")];
  // The step itself is there, with a provider to connect.
  expect(buttons().some((button) => button.textContent?.includes("OpenAI"))).toBe(true);
  // Nothing names credits while they are off sale; on sale they are a choice in the open list.
  expect(/credits/i.test(host.textContent ?? "")).toBe(onSale);
  expect(buttons().some((button) => button.textContent?.endsWith(" credits"))).toBe(onSale);
  await act(async () =>
    buttons()
      .find((button) => button.textContent === "Later")!
      .click(),
  );
  expect(rpc.onboarding.firstBot).toHaveBeenCalledOnce();
});

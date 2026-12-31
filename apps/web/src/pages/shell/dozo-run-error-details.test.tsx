// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (strings: TemplateStringsArray) => strings.join("") }),
}));
const billing = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("../../components/billing/SubscriptionGate", () => ({
  useBilling: () => ({ status: billing.value }),
}));
vi.mock("../../lib/query/query", () => ({
  useQueryUserId: () => "reader",
  useSpaceQueries: () => ({
    me: { queryOptions: () => ({ queryKey: ["me"], queryFn: async () => null }) },
  }),
}));

import { DozoRunErrorDetails, planLimitCode } from "./dozo-run-error-details";

const raw = '429: {"message":"Too many requests","metadata":{"provider":"Example"}}';
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
let client: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
  billing.value = null;
  vi.unstubAllGlobals();
});

async function render(me: { userId: string; isAdmin: boolean } | null, details = raw) {
  await act(async () => {
    client.setQueryData(["me"], me);
    root.render(
      <QueryClientProvider client={client}>
        <DozoRunErrorDetails details={details} />
      </QueryClientProvider>,
    );
  });
  expect(client.getQueryState(["me"])?.status).toBe("success");
}

it("keeps a run's raw failure from people who are not admins", async () => {
  await render({ userId: "reader", isAdmin: false });
  expect(container.innerHTML).toBe("");
  await render(null);
  expect(container.innerHTML).toBe("");
});

it("does not use another account's admin response to show raw details", async () => {
  await render({ userId: "other", isAdmin: true });
  expect(container.innerHTML).toBe("");
});

it("shows it, folded, to the deployment's admins", async () => {
  await render({ userId: "reader", isAdmin: true });
  const details = await vi.waitFor(() => {
    const found = container.querySelector('[data-slot="disclosure"]');
    if (!found) throw new Error("not shown yet");
    return found;
  });
  const summary = details.querySelector("button");
  expect(summary?.getAttribute("aria-expanded")).toBe("false");
  expect(summary?.textContent).toBe("Details");
  expect(details.querySelector("pre")?.textContent).toBe(raw);
});

it("shows a plan limit's code instead of the server's English sentence", async () => {
  const admin = { userId: "reader", isAdmin: true };
  const shown = async () =>
    vi.waitFor(() => {
      const pre = container.querySelector("pre");
      if (!pre) throw new Error("not shown yet");
      return pre.textContent;
    });
  billing.value = { state: "active", funding: "byok", byokTier: "standard" };
  await render(admin, "No computer hours left.");
  expect(await shown()).toBe("computer_not_in_plan");
  billing.value = { state: "active", funding: "byok", byokTier: "pro" };
  await render(admin, "No computer hours left. The computer was saved and stopped.");
  expect(await shown()).toBe("computer_hours_used");
  await render(admin, "All computers are busy. Try again shortly.");
  expect(await shown()).toBe("COMPUTERS_BUSY");
  billing.value = null;
  expect(planLimitCode(undefined, null)).toBeNull();
  expect(planLimitCode(raw, null)).toBeNull();
});

it("shows nothing where no query client is set up", async () => {
  await act(async () => root.render(<DozoRunErrorDetails details={raw} />));
  expect(container.innerHTML).toBe("");
});

// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { BillingStatus } from "@rakazo/contracts";
import { BYOK_TIERS, sandboxAllowanceHours } from "@rakazo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Runs on the branded tree only: Billing offers the paid plans once the brand rules are applied.

const billing = vi.hoisted(() => ({
  checkout: vi.fn(async (_terms: unknown) => ({ url: "#checkout" })),
  purchaseCredits: vi.fn(async (_terms: unknown) => ({ url: "#credit-checkout" })),
  computerUsage: vi.fn(async () => ({ computers: [], otherHours: 0 })),
}));
vi.mock("../lib/query/rpc", () => ({
  rpc: { billing },
  rpcForSpace: () => ({ billing }),
  createSpaceRpc: () => ({ billing }),
  selectedSpaceId: () => null,
  clearSpaceSelection: () => undefined,
}));
vi.mock("@lingui/react/macro", () => {
  const t = (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.flatMap((part, index) => [part, values[index] ?? ""]).join("");
  return {
    useLingui: () => ({ t, i18n: { locale: "en" } }),
    Trans: ({ children }: { children?: ReactNode }) => children,
  };
});
vi.mock("@rakazo/ui-web", () => {
  const Button = ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type="button" {...props} />
  );
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const containers = [
    "Card CardContent CardFooter CardHeader AlertDialog AlertDialogContent AlertDialogDescription",
    "AlertDialogFooter AlertDialogHeader AlertDialogTitle Dialog DialogContent DialogDescription",
    "DialogHeader DialogTitle Select SelectContent SelectGroup SelectItem SelectTrigger SelectValue",
    "ToggleGroup Disclosure",
  ].flatMap((names) => names.split(" "));
  return {
    Button,
    AlertDialogAction: Button,
    AlertDialogCancel: Button,
    ToggleGroupItem: Button,
    cn: (...names: unknown[]) => names.filter(Boolean).join(" "),
    toast: { error: vi.fn(), success: vi.fn() },
    SectionHeading: ({
      variant: _variant,
      ...props
    }: ComponentProps<"h3"> & { variant?: string }) => <h3 {...props} />,
    ...Object.fromEntries(containers.map((name) => [name, Container])),
  };
});

import { ModelCreditsSettings } from "./billing/ModelCredits";

const offers = (["pro", "max"] as const).map((tier) => ({
  tier,
  name: BYOK_TIERS[tier].name,
  monthlyPriceCents: BYOK_TIERS[tier].monthlyPriceCents ?? 0,
  annualPriceCents: BYOK_TIERS[tier].annualPriceCents,
  computerSize: BYOK_TIERS[tier].computerSize,
  computerHours: sandboxAllowanceHours(BYOK_TIERS[tier].computerAllowanceCents),
}));

/** What the server answers for an organization on Free. */
const free: BillingStatus = {
  funding: "byok",
  access: true,
  state: "none",
  canManage: true,
  creditPurchasesEnabled: false,
  byokPriceCents: null,
  byokAnnualPriceCents: null,
  byokTier: "standard",
  byokTiers: offers,
  byokFreeUntil: null,
  balanceUsd: 0,
  monthlyAmountCents: null,
  computerHoursLeft: 0,
  trialAvailable: false,
  trialDays: 7,
  price: null,
  seats: 1,
  trialEndsAt: null,
  currentPeriodEndsAt: null,
  cancelAtPeriodEnd: false,
  hasCustomer: false,
};

const { checkout } = billing;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render(status: BillingStatus, hasOwnModel?: boolean) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ModelCreditsSettings status={status} refresh={async () => {}} hasOwnModel={hasOwnModel} />
      </QueryClientProvider>,
    );
  });
}

function button(label: RegExp) {
  return [...container.querySelectorAll("button")].find((node) =>
    label.test(node.textContent ?? ""),
  );
}

beforeEach(() => {
  // The shared billing copy reads the global catalog, which the component mock does not cover.
  i18n.load("en", {});
  i18n.activate("en");
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  checkout.mockClear();
  billing.purchaseCredits.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("offers Premium first to an organization on Free, at the server's price", async () => {
  await render(free);
  const dollars = (BYOK_TIERS.pro.monthlyPriceCents ?? 0) / 100;
  const subscribe = button(/^Subscribe for /);
  expect(subscribe?.textContent).toBe(`Subscribe for $${dollars} / month`);
  expect(container.textContent).toContain("Premium Plus");
  await act(async () => subscribe?.click());
  expect(checkout).toHaveBeenCalledWith({ interval: "month", tier: "pro" });
});

it("announces no end date for Free", async () => {
  await render({ ...free, creditPurchasesEnabled: true });
  expect(container.textContent).toContain("Using your API key");
  expect(container.textContent).not.toContain("Free plan ends");
});

it("shows remaining starter credits without a fictitious deadline or a purchase button", async () => {
  await render({ ...free, balanceUsd: 2 }, false);
  expect(container.textContent).toContain("Using Dozo credits");
  expect(container.textContent).not.toContain("Free plan ends");
  expect(container.textContent).not.toContain("Using your API key");
  expect(button(/^Add credits$/)).toBeUndefined();
});

it("keeps a usage reset visible when credits are empty and purchases are disabled", async () => {
  await render({
    ...free,
    usedUpKinds: [{ kind: "image", resetsAt: "2030-01-15T12:00:00.000Z" }],
  });
  const notice = container.querySelector('[data-testid="used-up-kind"]');
  expect(notice?.textContent).toContain("Jan 15, 2030");
  expect(notice?.textContent).not.toContain("Added credits");
  expect(button(/^Add credits$/)).toBeUndefined();
});

function heading(text: string) {
  return [...container.querySelectorAll("h3")].find((node) => node.textContent === text);
}

it("keeps the plan and the model credits in separate cards, the plan first", async () => {
  await render({
    ...free,
    creditPurchasesEnabled: true,
    sharedSpace: { plan: "Free", usedBytes: 0, limitBytes: 500 * 1024 * 1024 },
  });
  const plan = container.querySelector('[data-testid="plan-card"]');
  expect(plan?.querySelector("h3")?.textContent).toBe("Plan");
  expect(plan?.textContent).toContain("Subscribe for ");
  expect(plan?.textContent).toContain("shared space");
  expect(plan?.textContent).not.toContain("Add credits");
  const credits = heading("Available credits")?.parentElement?.parentElement;
  expect(credits?.textContent).toContain("Add credits");
  expect(credits?.textContent).not.toContain("Subscribe for ");
  expect(plan?.compareDocumentPosition(credits as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

it("shows no credits that this server cannot sell, and no switch that is always off", async () => {
  await render({ ...free, hasCustomer: true });
  expect(heading("Available credits")).toBeUndefined();
  expect(heading("AI included")).toBeUndefined();
  expect(button(/^Add credits$/)).toBeUndefined();
  expect(button(/^Subscribe$/)).toBeUndefined();
  expect(button(/^Subscribe for /)).toBeDefined();
  expect(button(/^Manage billing$/)).toBeDefined();
});

it("keeps the credit controls where credits are sold", async () => {
  await render({ ...free, creditPurchasesEnabled: true });
  expect(heading("AI included")).toBeDefined();
  expect(button(/^Subscribe$/)).toBeDefined();
  expect(button(/^Add credits$/)).toBeDefined();
});

it("uses an offered amount for both the computer-hours top-up and monthly credits", async () => {
  await render({ ...free, creditPurchasesEnabled: true, creditAmounts: [5000] });
  const topUp = button(/^Add extra credits$/);
  expect(topUp?.disabled).toBe(false);
  await act(async () => topUp?.click());
  await act(async () => button(/^Continue to checkout$/)?.click());
  expect(billing.purchaseCredits).toHaveBeenCalledExactlyOnceWith({
    amountCents: 5000,
    monthly: false,
  });
  await act(async () => button(/^Subscribe$/)?.click());
  expect(billing.purchaseCredits).toHaveBeenLastCalledWith({
    amountCents: 5000,
    monthly: true,
  });
});

it.each([
  { canManage: false },
  { storeManaged: true as const },
  { creditPurchasesEnabled: false },
  { creditAmounts: [] },
])("blocks a credit purchase after the server withdraws it (%j)", async (change) => {
  const status = { ...free, creditPurchasesEnabled: true };
  await render(status);
  await act(async () => button(/^Add extra credits$/)?.click());
  expect(button(/^Continue to checkout$/)?.disabled).toBe(false);
  await render({ ...status, ...change });
  expect(button(/^Add extra credits$/)).toBeUndefined();
  expect(button(/^Add credits$/)).toBeUndefined();
  expect(button(/^Subscribe$/)).toBeUndefined();
  await act(async () => button(/^Continue to checkout$/)?.click());
  expect(billing.purchaseCredits).not.toHaveBeenCalled();
});

it("requires a fresh decision if the selected one-time price disappears", async () => {
  const status = { ...free, creditPurchasesEnabled: true };
  await render({ ...status, creditAmounts: [2000] });
  await act(async () => button(/^Add extra credits$/)?.click());
  expect(button(/^Continue to checkout$/)?.disabled).toBe(false);
  await render({ ...status, creditAmounts: [5000] });
  await act(async () => button(/^Continue to checkout$/)?.click());
  expect(billing.purchaseCredits).not.toHaveBeenCalled();
  await act(async () => button(/^Add extra credits$/)?.click());
  await act(async () => button(/^Continue to checkout$/)?.click());
  expect(billing.purchaseCredits).toHaveBeenCalledExactlyOnceWith({
    amountCents: 5000,
    monthly: false,
  });
});

it("keeps announcing the end of a free period", async () => {
  await render({
    ...free,
    byokPriceCents: offers[0]!.monthlyPriceCents,
    byokFreeUntil: "2030-01-15T12:00:00.000Z",
  });
  expect(container.textContent).toContain("Free plan ends Jan 15, 2030");
  expect(button(/^Subscribe for /)).toBeDefined();
});

it("offers a subscriber no second subscription", async () => {
  await render({
    ...free,
    state: "active",
    byokTier: "pro",
    byokPriceCents: offers[0]!.monthlyPriceCents,
    hasCustomer: true,
  });
  expect(button(/^Subscribe for /)).toBeUndefined();
  expect(container.querySelector('[data-testid="own-key-plan"]')?.textContent).toContain(
    `$${offers[0]!.monthlyPriceCents / 100} / month`,
  );
});

it("offers nothing to buy to a member who cannot manage billing", async () => {
  await render({ ...free, canManage: false });
  expect(button(/^Subscribe for /)).toBeUndefined();
});

it("starts no checkout that names no paid plan, whatever is pressed on Free", async () => {
  await render(free);
  for (const node of [...container.querySelectorAll("button")]) await act(async () => node.click());
  expect(checkout).toHaveBeenCalled();
  for (const [terms] of checkout.mock.calls)
    expect(["pro", "max"]).toContain((terms as { tier?: string }).tier);
});

function sharedSpaceRows() {
  const rows = container.querySelectorAll('[data-testid="shared-space"] p');
  return [...rows].map((row) => row.textContent);
}

it("names the plan and shows how much of its shared space is used", async () => {
  const MB = 1024 * 1024;
  await render({
    ...free,
    sharedSpace: { plan: "Free", usedBytes: 120 * MB, limitBytes: 500 * MB },
  });
  expect(sharedSpaceRows()).toEqual(["Free", "120 MB of 500 MB shared space"]);
  await render({
    ...free,
    sharedSpace: { plan: "Premium", usedBytes: 1.2 * 1024 * MB, limitBytes: 2 * 1024 * MB },
  });
  expect(sharedSpaceRows()).toEqual(["Premium", "1.2 GB of 2 GB shared space"]);
});

it("shows no shared space where the server sends none, as one that does not bill", async () => {
  await render(free);
  expect(container.querySelector('[data-testid="shared-space"]')).toBeNull();
});

it("starts on the plan and period picked on the landing page, once, then on the first plan", async () => {
  const { clearPlanIntent, savePlanIntent } = await import("../lib/dozo-plan-intent");
  savePlanIntent({ tier: "pro", period: "year" });
  await render(free);
  await act(async () => button(/^Subscribe for /)?.click());
  expect(checkout).toHaveBeenLastCalledWith({
    interval: BYOK_TIERS.pro.annualPriceCents ? "year" : "month",
    tier: "pro",
  });

  act(() => root.unmount());
  root = createRoot(container);
  clearPlanIntent();
  await render(free);
  await act(async () => button(/^Subscribe for /)?.click());
  expect(checkout).toHaveBeenLastCalledWith({ interval: "month", tier: "pro" });
});

it("falls back to the first plan when the picked one is not on offer", async () => {
  const { clearPlanIntent, savePlanIntent } = await import("../lib/dozo-plan-intent");
  savePlanIntent({ tier: "max", period: "month" });
  await render({ ...free, byokTiers: offers.filter((offer) => offer.tier === "pro") });
  await act(async () => button(/^Subscribe for /)?.click());
  expect(checkout).toHaveBeenLastCalledWith({ interval: "month", tier: "pro" });
  clearPlanIntent();
});

it("shows Free a plan that is coming soon on a button that cannot be pressed", async () => {
  const soonOffers = offers
    .filter((offer) => offer.tier === "pro")
    .map((offer) => ({ ...offer, comingSoon: true as const }));
  await render({ ...free, byokTiers: soonOffers });
  const dollars = (BYOK_TIERS.pro.monthlyPriceCents ?? 0) / 100;
  const soon = button(/^Coming soon$/);
  expect(soon?.disabled).toBe(true);
  // The plan and its price stand beside it, each on its own, not joined into the button.
  const plan = container.querySelector('[data-testid="plan-card"]')?.textContent ?? "";
  expect(plan).toContain(`Premium$${dollars} / monthComing soon`);
  expect(plan).not.toContain("·");
  expect(button(/^Subscribe for /)).toBeUndefined();
  expect(button(/^Yearly/)).toBeUndefined();
  for (const node of [...container.querySelectorAll("button")]) await act(async () => node.click());
  expect(checkout).not.toHaveBeenCalled();
});

it("shows when the plan renews once, below the plan, not again on the subscription", async () => {
  await render({
    ...free,
    state: "active",
    byokTier: "pro",
    byokPriceCents: offers[0]!.monthlyPriceCents,
    hasCustomer: true,
    currentPeriodEndsAt: "2030-01-15T12:00:00.000Z",
    planEnd: { at: "2030-01-15T12:00:00.000Z", renews: true },
  });
  expect(container.querySelector('[data-testid="plan-end"] > span')?.textContent).toBe(
    "Renews Jan 15, 2030",
  );
  expect(container.textContent?.match(/Jan 15, 2030/g)).toHaveLength(1);
});

it("shows when a granted plan ends, with no subscription", async () => {
  await render({
    ...free,
    byokTier: "max",
    planEnd: { at: "2030-01-15T12:00:00.000Z", renews: false },
  });
  expect(container.querySelector('[data-testid="plan-end"] > span')?.textContent).toBe(
    "Ends Jan 15, 2030",
  );
});

it("keeps the subscription's renewal when a granted plan above it ends first", async () => {
  await render({
    ...free,
    state: "active",
    byokTier: "max",
    byokPriceCents: offers[0]!.monthlyPriceCents,
    hasCustomer: true,
    currentPeriodEndsAt: "2030-02-15T12:00:00.000Z",
    planEnd: {
      at: "2030-01-15T12:00:00.000Z",
      renews: false,
      fallsTo: { from: "Premium Plus", to: "Premium" },
    },
  });
  expect(container.querySelector('[data-testid="plan-end"] > span')?.textContent).toBe(
    "Ends Jan 15, 2030",
  );
  expect(container.querySelector('[data-testid="plan-end-left"]')?.textContent).toBe(
    "Premium Plus → Premium",
  );
  expect(container.querySelector('[data-testid="own-key-plan"]')?.textContent).toContain(
    "Renews Feb 15, 2030",
  );
});

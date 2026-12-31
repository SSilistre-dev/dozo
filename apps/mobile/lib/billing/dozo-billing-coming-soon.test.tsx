// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { notifyManager } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BillingScreen from "../../app/(settings)/billing";
import { queryClient } from "../query/query";

// Runs on the branded tree: the plan offers and the Billing rows exist once the brand rules apply.

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), store: false, platform: { OS: "ios" } }));
vi.mock("../dozo-store-build", async (original) => ({
  ...(await original<typeof import("../dozo-store-build")>()),
  get storeBuild() {
    return mocks.store;
  },
}));
vi.mock("../platform/app-version", () => ({ analyticsAppVersion: () => undefined }));
vi.mock("../layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("../i18n/i18n", () => ({ useDateLocale: () => "en-US", dateLocaleForUi: () => "en-US" }));
// The iOS app is built without the purchase module, so it may link to web checkout.
vi.mock("./store-purchase", () => ({ storeLibrary: async () => null }));
vi.mock("./referral", () => ({ rememberReferral: vi.fn() }));
vi.mock("../settings/settings-sheet", () => ({ openFromSettingsSheet: vi.fn() }));
vi.mock("expo-web-browser", () => ({ openAuthSessionAsync: vi.fn() }));
vi.mock("expo-router", () => ({
  Redirect: ({ href }: { href: string }) => <a href={href}>chats</a>,
  useRouter: () => ({ replace: vi.fn() }),
  useIsFocused: () => true,
  useFocusEffect: vi.fn(),
}));
vi.mock("../api/api", () => ({
  rpc: mocks.rpc,
  currentApiBase: () => "https://app.example.test",
  selectedSpaceId: () => "space-1",
  captureApiRequestContext: async () => ({
    apiBase: "https://app.example.test",
    sessionGeneration: 1,
    headers: {},
  }),
}));
vi.mock("../api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../platform/app-foreground", () => ({ useAppForeground: () => true }));
vi.mock("@expo/ui/community/menu", () => ({
  MenuView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/settings/settings-group", () => ({
  useStackedSettings: () => false,
  SettingsGroup: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  // A row as the screen reads it: title, detail and value, whether it opens something, its chevron.
  SettingsRow: (props: {
    title: string;
    detail?: string;
    value?: string;
    chevron?: string;
    prominent?: boolean;
    onPress?: () => void;
  }) => (
    <p data-row="" data-opens={props.onPress ? "yes" : "no"} data-chevron={props.chevron ?? ""}>
      {[props.title, props.detail, props.value].filter(Boolean).join(" | ")}
    </p>
  ),
}));
vi.mock("../../components/dozo-plan-end-row", () => ({
  DozoPlanEndRow: ({ end }: { end: { at: string } }) => <p data-plan-end={end.at} />,
}));
vi.mock("react-native", () => {
  const View = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    ScrollView: View,
    Alert: { alert: vi.fn() },
    Linking: { openURL: vi.fn() },
    Platform: mocks.platform,
    Share: { share: vi.fn() },
    StyleSheet: { create: (styles: unknown) => styles },
  };
});

notifyManager.setScheduler((callback) => callback());
i18n.loadAndActivate({ locale: "en", messages: {} });

const premium = {
  tier: "pro",
  name: "Premium",
  monthlyPriceCents: 4900,
  annualPriceCents: null,
  computerSize: "large",
  computerHours: 100,
};
/** A Free owner on the hosted server, as the status reads while Premium is not on sale. */
const freeOwner = {
  state: "none",
  access: true,
  canManage: true,
  hasCustomer: false,
  funding: "byok",
  byokTier: "standard",
  byokPriceCents: null,
  byokFreeUntil: null,
  balanceUsd: 0,
  monthlyAmountCents: null,
  creditPurchasesEnabled: false,
  computerHoursLeft: 0,
  referral: null,
  sharedSpace: { plan: "Free", usedBytes: 0, limitBytes: 500 * 1024 * 1024 },
  byokTiers: [{ ...premium, comingSoon: true }],
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient.clear();
  mocks.store = false;
  mocks.platform.OS = "ios";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function render(status: object) {
  mocks.rpc.mockImplementation(async (method: string) => {
    if (method === "billing/status") return status;
    throw new Error(`Unexpected ${method}`);
  });
  await act(async () => root.render(<BillingScreen />));
  // iOS reads whether it may link to web checkout; Android and the closed store build never ask.
  if (!mocks.store && mocks.platform.OS === "ios")
    await act(async () => {
      await vi.waitFor(() => expect(queryClient.getQueryData(["web-checkout"])).toBe(true));
    });
}
const rows = () => [...container.querySelectorAll<HTMLElement>("[data-row]")];
const row = (text: string) => rows().find((candidate) => candidate.textContent === text);

describe("mobile Billing while no paid plan is on sale", () => {
  it("shows a Free owner one plain Premium row, coming soon, with no price and no plan picker", async () => {
    await render(freeOwner);
    const texts = rows().map((candidate) => candidate.textContent ?? "");
    expect(texts.some((text) => /Choose a plan|Change plan/.test(text))).toBe(false);
    expect(texts.some((text) => text.startsWith("Shared space | Free | "))).toBe(true);
    const soon = row("Premium | Coming soon");
    expect(soon).toBeDefined();
    expect(soon?.dataset).toMatchObject({ opens: "no", chevron: "" });
    expect(soon?.textContent).not.toMatch(/\$|49/);
  });

  it("shows a Free owner on Android the same: no plan picker while nothing is on sale", async () => {
    mocks.platform.OS = "android";
    await render(freeOwner);
    const texts = rows().map((candidate) => candidate.textContent ?? "");
    expect(texts.some((text) => /Choose a plan|Change plan|Add credits/.test(text))).toBe(false);
    expect(row("Premium | Coming soon")?.dataset).toMatchObject({ opens: "no" });
  });

  it.each(["ios", "android"])("keeps the plan picker on %s once a plan is on sale", async (os) => {
    mocks.platform.OS = os;
    await render({ ...freeOwner, byokTiers: [premium] });
    expect(
      rows().some((candidate) => /Choose a plan|Change plan/.test(candidate.textContent ?? "")),
    ).toBe(true);
    expect(row("Premium | Coming soon")).toBeUndefined();
  });

  it("keeps the plan picker for an organization that already pays", async () => {
    await render({ ...freeOwner, funding: "credits", monthlyAmountCents: 3000, state: "active" });
    expect(
      rows().some((candidate) => /Choose a plan|Change plan/.test(candidate.textContent ?? "")),
    ).toBe(true);
  });

  it("shows a member who does not manage billing neither the picker nor the row", async () => {
    await render({ ...freeOwner, canManage: false });
    const texts = rows().map((candidate) => candidate.textContent ?? "");
    expect(texts.some((text) => /Choose a plan|Change plan|Coming soon/.test(text))).toBe(false);
  });

  it("does not sell a coming-soon tier as a cancelled trial's renewal", async () => {
    await render({
      ...freeOwner,
      state: "trialing",
      byokPriceCents: 1500,
      cancelAtPeriodEnd: true,
      trialEndsAt: "2027-03-04T00:00:00Z",
    });
    expect(row("Renew plan")).toBeUndefined();
    expect(rows().some((item) => item.textContent?.startsWith("Ends | "))).toBe(true);
  });

  it.each([false, true])("shows the trial end once with planEnd present (%s)", async (hasEnd) => {
    const at = "2027-03-04T00:00:00Z";
    await render({
      ...freeOwner,
      state: "trialing",
      standardComputerHours: true,
      trialEndsAt: at,
      planEnd: hasEnd ? { at, renews: false } : undefined,
    });
    expect(container.querySelector("[data-plan-end]")?.getAttribute("data-plan-end")).toBe(
      hasEnd ? at : undefined,
    );
    expect(rows().filter((item) => item.textContent?.startsWith("Trial ends | "))).toHaveLength(
      hasEnd ? 0 : 1,
    );
    expect(row("Standard hours by computer")?.dataset.opens).toBe("yes");
  });

  it("shows nothing of it in the App Store build: no plan, price or coming soon", async () => {
    mocks.store = true;
    await render(freeOwner);
    expect(rows()).toHaveLength(0);
    expect(container.textContent).toBe("chats");
  });
});

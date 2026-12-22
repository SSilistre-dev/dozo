// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deferred } from "@rakazo/core/test-async";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  DozoSettingsNavGroups,
  dozoSettingsNavGroups,
  NOTICES_PAGE,
  useDozoSettingsSearch,
} from "./dozo-settings-nav";
import type { SettingsNavItem } from "./settings/settings-nav";
import { useSettingsSearch } from "./settings/settings-search";
import type { SettingsSection } from "./shell/shell-overlay-url";

const capabilities = vi.hoisted(() => ({
  fetchAuthCapabilities: vi.fn<() => Promise<{ notices?: boolean }>>(async () => ({})),
}));
vi.mock("../lib/auth/auth-capabilities", () => capabilities);

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

const Icon = () => null;
const item = (id: string): SettingsNavItem => ({
  id: id as SettingsSection,
  label: `${id[0]?.toUpperCase()}${id.slice(1)}`,
  icon: Icon,
});
// Upstream's nav order, every section available.
const ALL = [
  "general",
  "models",
  "confirmations",
  "vault",
  "wallet",
  "memory",
  "voice",
  "live",
  "messaging",
  "computer",
  "labs",
  "usage",
  "billing",
  "spaces",
  "organization",
  "updates",
].map(item);

const ids = (groups: ReturnType<typeof dozoSettingsNavGroups>) =>
  groups.map((group) => [group.id, group.items.map((entry) => entry.id)]);

it("groups the sections under Account, Bots and App in the design's order", () => {
  expect(ids(dozoSettingsNavGroups(ALL))).toEqual([
    ["account", ["general", "spaces", "usage", "billing", "organization"]],
    [
      "bots",
      [
        "models",
        "confirmations",
        "vault",
        "wallet",
        "memory",
        "voice",
        "live",
        "messaging",
        "computer",
      ],
    ],
    ["app", ["labs", "updates"]],
  ]);
});

it("shows only the sections the deployment offers and leaves an empty group out", () => {
  const offered = ALL.filter(
    (entry) => !["labs", "updates", "billing", "wallet"].includes(entry.id),
  );
  expect(ids(dozoSettingsNavGroups(offered))).toEqual([
    ["account", ["general", "spaces", "usage", "organization"]],
    [
      "bots",
      ["models", "confirmations", "vault", "memory", "voice", "live", "messaging", "computer"],
    ],
  ]);
});

it("puts a section it does not know yet under App instead of dropping it", () => {
  expect(ids(dozoSettingsNavGroups([item("general"), item("newthing")]))).toEqual([
    ["account", ["general"]],
    ["app", ["newthing"]],
  ]);
});

const mounted: Array<() => void> = [];
afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
  vi.unstubAllGlobals();
});

/** No request of its own: the nav reads the capabilities the app already loaded. */
const fetchSpy = vi.fn<typeof fetch>(async () => new Response(null, { status: 500 }));

const OFFERED = ALL.filter((entry) => entry.id !== "updates");

function render(section: SettingsSection, disabled = false, items = OFFERED) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetchSpy);
  const container = document.createElement("nav");
  document.body.append(container);
  const root = createRoot(container);
  const onSectionChange = vi.fn();
  act(() =>
    root.render(
      <DozoSettingsNavGroups
        items={items}
        section={section}
        disabled={disabled}
        onSectionChange={onSectionChange}
      />,
    ),
  );
  mounted.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  return { container, onSectionChange };
}

it("labels each group with its heading and keeps upstream's buttons, ids and current page", () => {
  const { container, onSectionChange } = render("usage");
  const groups = [...container.querySelectorAll("fieldset[data-dozo-settings-group]")];
  expect(
    groups.map(
      (group) => document.getElementById(group.getAttribute("aria-labelledby") ?? "")?.textContent,
    ),
  ).toEqual(["Account", "Bots", "App"]);
  const current = container.querySelectorAll('[aria-current="page"]');
  expect([...current].map((button) => button.getAttribute("data-testid"))).toEqual([
    "settings-nav-usage",
  ]);
  const vault = container.querySelector<HTMLButtonElement>('[data-testid="settings-nav-vault"]');
  expect(vault?.textContent).toBe("Vault");
  act(() => vault?.click());
  expect(onSectionChange).toHaveBeenCalledWith("vault");
  expect(container.querySelectorAll("button")).toHaveLength(15);
});

it("marks Spaces while a space's page is open, and disables every button while a panel is busy", () => {
  const { container } = render("space" as SettingsSection, true);
  expect(container.querySelector('[aria-current="page"]')?.getAttribute("data-testid")).toBe(
    "settings-nav-spaces",
  );
  expect([...container.querySelectorAll("button")].every((button) => button.disabled)).toBe(true);
});

it("links the third-party notices only where the server says it has them", async () => {
  capabilities.fetchAuthCapabilities.mockResolvedValueOnce({ notices: true });
  const local = render("general");
  await act(async () => {});
  const link = local.container.querySelector<HTMLAnchorElement>(
    '[data-testid="settings-nav-licenses"]',
  );
  expect(link?.getAttribute("href")).toBe(NOTICES_PAGE);
  expect(link?.textContent).toBe("Licenses");
  expect(link?.target).toBe("_blank");

  // A hosted server says nothing (or no): no link, and no request for a page it does not have.
  const hosted = render("general");
  capabilities.fetchAuthCapabilities.mockResolvedValueOnce({ notices: false });
  const refused = render("general");
  capabilities.fetchAuthCapabilities.mockRejectedValueOnce(new TypeError("offline"));
  const offline = render("general");
  await act(async () => {});
  for (const nav of [hosted, refused, offline]) {
    expect(nav.container.querySelector('[data-testid="settings-nav-licenses"]')).toBeNull();
  }
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("keeps only the Licenses link while a search leaves the nav no sections", async () => {
  capabilities.fetchAuthCapabilities.mockResolvedValueOnce({ notices: true });
  const { container } = render("general", false, []);
  await act(async () => {});
  expect(container.querySelector("button")).toBeNull();
  expect(container.querySelector('[data-testid="settings-nav-licenses"]')).not.toBeNull();
});

it("ignores an answer that arrives after the nav closed", async () => {
  const late = deferred<{ notices?: boolean }>();
  capabilities.fetchAuthCapabilities.mockReturnValueOnce(late.promise);
  render("general");
  for (const unmount of mounted.splice(0)) unmount();
  await act(async () => late.resolve({ notices: true }));
  expect(document.querySelector('[data-testid="settings-nav-licenses"]')).toBeNull();
});

// Runs on the branded tree, where the rules that put the fork's rows in the settings have applied.
// Every row is here with the words it is searched by; `row` says a pick lands on the row itself, not
// only on its section. A new fork component in the settings fails this until it is listed.
const FORK_ROWS: Record<string, { section: string; query: string; row?: true } | string> = {
  DozoAppearancePicker: { section: "general", query: "Appearance", row: true },
  DozoMessageColorPicker: { section: "general", query: "Message color", row: true },
  DozoQuietHoursRow: { section: "general", query: "Quiet hours", row: true },
  DozoDailyDigestRow: { section: "general", query: "Daily digest", row: true },
  DozoDeviceNotifyRow: { section: "general", query: "Notifications on this device", row: true },
  DozoDesktopAppRow: { section: "general", query: "Desktop app", row: true },
  DozoActivityLogRow: { section: "general", query: "Activity" },
  DozoHostedLinkRow: { section: "general", query: "Dozo account" },
  DozoAccessTokensRow: { section: "general", query: "Access tokens", row: true },
  DozoSealedBackupRow: { section: "general", query: "Backup", row: true },
  DozoSendLimitRow: { section: "confirmations", query: "Daily sends per bot", row: true },
  DozoHostedAsksRow: { section: "confirmations", query: "Ask before commands on bot computers" },
  DozoCommandRules: { section: "confirmations", query: "Commands" },
  DozoOrganizationLogoRow: { section: "organization", query: "Logo" },
  DozoUsageSettingsPanel: { section: "usage", query: "Download CSV" },
  DozoBulkApprovalRules: "a button beside upstream's rules, not a setting",
  DozoSettingsNavGroups: "the nav itself; its Licenses link stays while searching",
};

it("finds every fork settings row in the settings search", () => {
  const src = (file: string) => readFileSync(join(import.meta.dirname, "..", file), "utf8");
  const shown = [
    "pages/settings/AccountSettingsOverlay.tsx",
    "pages/settings/OrganizationSettingsPanel.tsx",
    "pages/settings/SettingsOverlay.tsx",
    "components/settings/ApprovalRulesSettings.tsx",
  ].flatMap((file) => [...src(file).matchAll(/<(Dozo[A-Za-z]+)/g)].map((hit) => hit[1]));
  expect([...new Set(shown)].sort()).toEqual(Object.keys(FORK_ROWS).sort());

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("dozoDesktopShell", true);
  let search: ReturnType<typeof useSettingsSearch> | undefined;
  function Search() {
    search = useSettingsSearch(ALL, [], false, "general" as SettingsSection, false);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Search />));
  mounted.push(() => act(() => root.unmount()));
  const found = (query: string) => {
    act(() => search?.setQuery(query));
    return search?.visible.map(({ item: { id }, label }) => ({ id, label }));
  };
  for (const [name, row] of Object.entries(FORK_ROWS)) {
    if (typeof row === "string") continue;
    expect(found(row.query), name).toContainEqual({
      id: row.section,
      label: row.row ? row.query : undefined,
    });
  }
  // The local models and a desktop switch have no component of their own in these files.
  expect(found("Run on this computer")).toContainEqual({ id: "models", label: undefined });
  expect(found("Push to talk")).toContainEqual({ id: "general", label: "Desktop app" });
});

it("offers the desktop app's row in the search only inside the desktop app", () => {
  let labels: (string | undefined)[] = [];
  function Rows() {
    labels = (useDozoSettingsSearch().rows.general ?? []).map(({ label }) => label);
    return null;
  }
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Rows />));
  mounted.push(() => act(() => root.unmount()));
  expect(labels).toContain("Quiet hours");
  expect(labels).not.toContain("Desktop app");
});

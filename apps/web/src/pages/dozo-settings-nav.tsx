import { useLingui } from "@lingui/react/macro";
import { Scale } from "lucide-react";
import { useEffect, useState } from "react";
import { inDesktopShell } from "../components/dozo-desktop-app";
import { fetchAuthCapabilities } from "../lib/auth/auth-capabilities";
import type { SettingsNavItem } from "./settings/settings-nav";
import type { SettingsSection } from "./shell/shell-overlay-url";

/**
 * The settings sections under three quiet headings (dozo/design/settings-v2.html): the account's
 * own pages, what the bots use, and the app itself. Which sections exist is still upstream's
 * decision (plan, role, desktop); a heading with none of its sections is left out, and a section
 * this list does not know yet goes under App, so nothing upstream adds is lost.
 */
const DOZO_SETTINGS_NAV_GROUPS = {
  account: ["general", "spaces", "usage", "billing", "organization"],
  bots: [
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
  app: ["labs", "updates"],
} as const satisfies Record<string, readonly SettingsSection[]>;

export type DozoSettingsNavGroupId = keyof typeof DOZO_SETTINGS_NAV_GROUPS;

/** The available items in their group and group order; empty groups are dropped. */
export function dozoSettingsNavGroups(
  items: SettingsNavItem[],
): { id: DozoSettingsNavGroupId; items: SettingsNavItem[] }[] {
  const listed = new Set<string>(Object.values(DOZO_SETTINGS_NAV_GROUPS).flat());
  return (Object.keys(DOZO_SETTINGS_NAV_GROUPS) as DozoSettingsNavGroupId[])
    .map((id) => {
      const order: readonly string[] = DOZO_SETTINGS_NAV_GROUPS[id];
      const own = order
        .map((section) => items.find((item) => item.id === section))
        .filter((item): item is SettingsNavItem => Boolean(item));
      const unknown = id === "app" ? items.filter((item) => !listed.has(item.id)) : [];
      return { id, items: [...own, ...unknown] };
    })
    .filter((group) => group.items.length > 0);
}

type SearchRow = { label: string; terms?: string[] };

/**
 * What the fork adds to the settings search (`settings/settings-search.ts`). `rows` are found under
 * their own label, which picking one scrolls to, so each is the text its row shows. `words` find the
 * section alone: the row itself shows only when the server offers it, or has no label of its own.
 */
export function useDozoSettingsSearch(): {
  rows: Partial<Record<SettingsSection, SearchRow[]>>;
  words: Partial<Record<SettingsSection, string[]>>;
} {
  const { t } = useLingui();
  return {
    rows: {
      general: [
        { label: t`Message color` },
        { label: t`Quiet hours` },
        { label: t`Daily digest` },
        { label: t`Notifications on this device` },
        ...(inDesktopShell()
          ? [
              {
                label: t`Desktop app`,
                terms: [
                  t`Open at login`,
                  t`Keep running in background`,
                  t`Push to talk`,
                  t`Let bots use this computer`,
                  t`Password manager`,
                  t`Change server`,
                  t`Version`,
                ],
              },
            ]
          : []),
        { label: t`Access tokens` },
        { label: t`Backup`, terms: [t`Back up`, t`Restore`] },
      ],
      confirmations: [{ label: t`Daily sends per bot` }],
    },
    words: {
      general: [t`Activity`, t`Dozo account`],
      confirmations: [t`Ask before commands on bot computers`, t`Commands`],
      organization: [t`Logo`],
      models: [t`Run on this computer`],
      usage: [t`Download CSV`],
    },
  };
}

/** The third-party notices the local server bundle carries (`dozo/server-bundle/notices.mjs`). */
export const NOTICES_PAGE = "/third-party-notices.html";

/**
 * Whether this server ships the notices page, as its public capabilities say (`notices`, set by
 * the local server bundle only). The app loads those once at start, so this sends no request of
 * its own and a hosted server, which has no such page, is never asked for it.
 */
function useNoticesPage(): boolean {
  const [present, setPresent] = useState(false);
  useEffect(() => {
    let current = true;
    fetchAuthCapabilities()
      .then(
        (capabilities) => capabilities.notices === true,
        () => false,
      )
      .then((shipped) => {
        if (current) setPresent(shipped);
      });
    return () => {
      current = false;
    };
  }, []);
  return present;
}

/** The settings nav's buttons, upstream's markup and behaviour, grouped under their headings. */
export function DozoSettingsNavGroups({
  items,
  section,
  disabled,
  onSectionChange,
}: {
  items: SettingsNavItem[];
  section: SettingsSection;
  disabled: boolean;
  onSectionChange: (section: SettingsSection) => void;
}) {
  const { t } = useLingui();
  const notices = useNoticesPage();
  const labels: Record<DozoSettingsNavGroupId, string> = {
    account: t`Account`,
    bots: t`Bots`,
    app: t`App`,
  };
  const groups = dozoSettingsNavGroups(items).map((group) => (
    <fieldset
      key={group.id}
      aria-labelledby={`dozo-settings-nav-${group.id}`}
      data-dozo-settings-group={group.id}
      className="contents m-0 min-w-0 border-0 p-0 md:flex md:flex-col md:gap-0.5"
    >
      <div
        id={`dozo-settings-nav-${group.id}`}
        className="hidden md:block"
        data-dozo-settings-label
      >
        {labels[group.id]}
      </div>
      {group.items.map((item) => {
        const Icon = item.icon;
        // A space's page is reached from Spaces, so Spaces stays marked.
        const active = item.id === (section === "space" ? "spaces" : section);
        return (
          <button
            key={item.id}
            type="button"
            data-testid={`settings-nav-${item.id}`}
            aria-current={active ? "page" : undefined}
            disabled={disabled}
            onClick={() => onSectionChange(item.id)}
            className={`flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-body transition-colors disabled:pointer-events-none disabled:opacity-50 ${
              active
                ? "bg-accent text-accent-foreground"
                : "text-muted-foreground hover:bg-accent hover:text-foreground"
            }`}
          >
            <Icon className="size-4 shrink-0" strokeWidth={1.75} />
            <span className="min-w-0 whitespace-nowrap md:whitespace-normal">{item.label}</span>
          </button>
        );
      })}
    </fieldset>
  ));
  if (!notices) return groups;
  return [
    ...groups,
    <a
      key="licenses"
      href={NOTICES_PAGE}
      target="_blank"
      rel="noreferrer"
      data-testid="settings-nav-licenses"
      className="flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-body text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      <Scale className="size-4 shrink-0" strokeWidth={1.75} />
      <span className="whitespace-nowrap">{t`Licenses`}</span>
    </a>,
  ];
}

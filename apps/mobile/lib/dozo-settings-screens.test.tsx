// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { dozoLocalDay } from "@rakazo/core";
import { deferred, flush } from "@rakazo/core/test-async";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Runs on the branded tree: the usage, command rule, quiet hours and pool procedures exist once
// the brand rules apply.

type Header = {
  title?: string;
  action?: { label: string; onPress: () => void } | null;
};
type MenuAction = {
  id: string;
  title: string;
  state?: string;
  attributes?: { disabled?: boolean; destructive?: boolean };
  subactions?: MenuAction[];
  displayInline?: boolean;
};

const ui = vi.hoisted(() => ({
  rpc: vi.fn(),
  alert: vi.fn(),
  share: vi.fn(),
  push: vi.fn(),
  haptic: vi.fn(),
  header: undefined as Header | undefined,
  rosterReads: [] as (() => unknown)[],
  menus: [] as { title: string; actions: MenuAction[]; press: (id: string) => void }[],
  a11y: {} as Record<string, { names: string[]; act: (name: string) => void }>,
  pushToken: null as string | null,
}));

vi.mock("react-native", () => ({
  Alert: { alert: ui.alert },
  Share: { share: ui.share },
  StyleSheet: { create: <T,>(styles: T) => styles },
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ActivityIndicator: () => <i>busy</i>,
  Modal: ({ children }: { children?: ReactNode }) => <dialog open>{children}</dialog>,
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: ui.push }) }));
vi.mock("@expo/ui/community/menu", () => ({
  MenuView: ({
    title,
    actions,
    onPressAction,
    children,
  }: {
    title: string;
    actions: MenuAction[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
    children?: ReactNode;
  }) => {
    ui.menus.push({ title, actions, press: (id) => onPressAction({ nativeEvent: { event: id } }) });
    return <>{children}</>;
  },
}));
vi.mock("./appearance/appearance", () => ({ mobileTokens: () => ({ destructive: "red" }) }));
vi.mock("./native/native", () => ({
  native: { groupedPage: "grouped", secondaryLabel: "secondary" },
  useResolvedAppearance: () => "dark",
  useMobileTokens: () => ({}),
  useThemedStyles: (create: () => unknown) => create(),
}));
vi.mock("./i18n/i18n", () => ({ dateLocaleForUi: () => "en-US", useUiLocale: () => "en" }));
vi.mock("./navigation/screen-header", () => ({
  useScreenHeader: (header: Header) => {
    ui.header = header;
  },
}));
vi.mock("./layout/side-insets", () => ({ useSideInsets: () => ({}), useSheetPadding: () => ({}) }));
vi.mock("./native/haptics", () => ({ hapticSuccess: ui.haptic }));
vi.mock("../components/native/glass-surface", () => ({
  GlassSurface: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock("../components/native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../components/native/sheet-bar", () => ({
  SheetBar: ({ leading, trailing }: { leading: ReactNode; trailing: ReactNode }) => (
    <header>
      {leading}
      {trailing}
    </header>
  ),
  SheetBarClose: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("./api/roster-signals", () => ({
  useRosterSignals: (read: () => unknown, enabled: boolean) => {
    if (enabled) ui.rosterReads.push(read);
  },
}));
vi.mock("./api/user-error", () => ({
  errorText: (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback,
}));
vi.mock("./api/api-server", () => ({}));
vi.mock("./auth/api-auth", () => ({}));
vi.mock("./api/api-live", () => ({}));
vi.mock("./api/api", () => ({
  currentApiBase: () => "https://app.example.test",
  selectedSpaceId: () => "space",
  captureApiRequestContext: async (spaceId: string | null = "space") => ({
    apiBase: "https://app.example.test",
    sessionGeneration: 1,
    headers: spaceId ? { "x-rakazo-space-id": spaceId } : {},
  }),
  rpc: ui.rpc,
}));
vi.mock("./api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("./notifications/dozo-push-token", () => ({ dozoPushToken: async () => ui.pushToken }));
vi.mock("../components/native/native-segmented-control", () => ({
  NativeSegmentedControl: ({
    options,
    onChange,
    value,
  }: {
    options: { value: string; label: string }[];
    onChange: (value: string) => void;
    value: string;
  }) => (
    <nav>
      {options.map((option) => (
        <button
          type="button"
          key={option.value}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </nav>
  ),
}));
vi.mock("../components/native/native-action-button", () => ({
  NativeActionButton: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
// Select and its sheet are tested on their own, at the end.
vi.mock("../components/dozo-bulk-rules", () => ({ DozoBulkCommandRules: () => null }));
vi.mock("../components/settings/settings-group", () => ({
  SettingsGroup: ({ children }: { children?: ReactNode }) => <ul>{children}</ul>,
  SettingsRow: ({
    title,
    detail,
    value,
    dimmed,
    onPress,
    accessibilityState,
    accessibilityActions,
    onAccessibilityAction,
  }: {
    title: string;
    detail?: string;
    value?: string;
    dimmed?: boolean;
    onPress?: () => void;
    accessibilityState?: { checked?: boolean };
    accessibilityActions?: { name: string; label: string }[];
    onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
  }) => {
    if (accessibilityActions)
      ui.a11y[title] = {
        names: accessibilityActions.map((action) => `${action.name}:${action.label}`),
        act: (name) => onAccessibilityAction?.({ nativeEvent: { actionName: name } }),
      };
    return (
      <li data-dimmed={dimmed ? "yes" : undefined}>
        <button
          type="button"
          data-checked={accessibilityState?.checked}
          onClick={onPress}
          onDoubleClick={() => onAccessibilityAction?.({ nativeEvent: { actionName: "remove" } })}
        >
          {title}
        </button>
        {detail ? <small>{detail}</small> : null}
        {value ? <b>{value}</b> : null}
      </li>
    );
  },
  SettingsSwitch: ({
    label,
    detail,
    value,
    disabled,
    onChange,
  }: {
    label: string;
    detail?: string;
    value: boolean;
    disabled?: boolean;
    onChange: (value: boolean) => void;
  }) => (
    <li>
      <label>
        <input
          type="checkbox"
          checked={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        {label}
      </label>
      {detail ? <small>{detail}</small> : null}
    </li>
  ),
}));

import DozoActivity from "../app/(settings)/dozo-activity";
import DozoCommands from "../app/(settings)/dozo-commands";
import DozoUsage from "../app/(settings)/dozo-usage";
import { DozoCommandsRow, dozoUsageLink } from "../components/dozo-account-rows";
import { DozoBotNotifyRow } from "../components/dozo-bot-notify-row";
import { DozoGeneralRows } from "../components/dozo-general-rows";
import { DozoModelPoolSwitch } from "../components/dozo-model-pool-switch";
import { DozoBulkApprovals } from "../components/thread/dozo-bulk-approvals";
import type { MobileMessage, MobileSnapshot } from "./api/mobile-types";
import { dozoActivityAction } from "./dozo-activity";
import { queryClient } from "./query/query";

let answers: Record<string, unknown>;
let root: Root;
let container: HTMLDivElement;

async function render(node: ReactNode) {
  await act(async () => root.render(node));
  await act(() => flush());
}
const settle = (check: () => void) => act(() => vi.waitFor(check));
const text = () => container.textContent ?? "";
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((entry) => entry.textContent === label);
const calls = (path: string) => ui.rpc.mock.calls.filter(([called]) => called === path);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  queryClient.clear();
  answers = {};
  ui.rpc.mockReset().mockImplementation(async (path: string, input: unknown) => {
    const value = answers[path];
    if (value instanceof Error) throw value;
    return typeof value === "function" ? value(input) : value;
  });
  for (const mock of [ui.alert, ui.share, ui.push, ui.haptic]) mock.mockReset();
  ui.share.mockResolvedValue({ action: "sharedAction" });
  ui.header = undefined;
  ui.rosterReads = [];
  ui.menus = [];
  ui.a11y = {};
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

describe("usage on mobile", () => {
  const model = {
    key: "m",
    name: "fast-model",
    detail: "Provider",
    state: "live",
    modelCalls: 1200,
    inputTokens: 10,
    outputTokens: 5,
    totalTokens: 15,
    costUsd: 1.5,
  };

  it("groups the spend by model, bot or routine, as the server groups it", async () => {
    answers["dozoUsage/breakdown"] = ({ by }: { by: string }) =>
      by === "model"
        ? [model, { ...model, key: "t", name: "tiny", detail: null, costUsd: 0.004 }]
        : [
            { ...model, key: "a", name: null, state: "unknown", totalTokens: null, costUsd: null },
            { ...model, key: "b", name: null, state: "none" },
            { ...model, key: "c", name: "Old bot", detail: "x", state: "deleted" },
            { ...model, key: "d", name: null, state: "live" },
          ];
    await render(<DozoUsage />);
    await settle(() => expect(text()).toContain("fast-model"));
    expect(ui.header?.title).toBe("Usage");
    expect(text()).toContain("Provider, 1,200 calls, 15 tokens");
    expect(text()).toContain("$1.50");
    expect(text()).toContain("<$0.01");

    act(() => button("Bot")!.click());
    await settle(() => expect(text()).toContain("Unknown"));
    expect(text()).toContain("No bot");
    expect(text()).toContain("Deleted, 1,200 calls");
    expect(text()).toContain("—");
    expect(container.querySelectorAll("[data-dimmed]").length).toBe(3);

    act(() => button("Routine")!.click());
    await settle(() => expect(text()).toContain("No routine"));
    expect(calls("dozoUsage/breakdown").map(([, input]) => input)).toEqual([
      { by: "model" },
      { by: "bot" },
      { by: "routine" },
    ]);
  });

  it("groups by day, and offers person only to whom the server says may see it", async () => {
    answers["dozoUsage/breakdown"] = ({ by }: { by: string }) =>
      by === "day"
        ? [
            { ...model, key: "2026-11-21", name: "2026-11-21", detail: null },
            { ...model, key: "2026-11-20", name: "2026-11-20", detail: null, costUsd: 0.5 },
          ]
        : by === "person"
          ? [{ ...model, key: "u", name: "Ada", detail: "ada@example.test" }]
          : [model];
    answers["dozoUsage/scope"] = { person: false };
    await render(<DozoUsage />);
    await settle(() => expect(text()).toContain("fast-model"));
    expect(button("Person")).toBeUndefined();
    act(() => button("Day")!.click());
    await settle(() => expect(text()).toContain("Sat, Nov 21"));
    expect(text()).toContain("Fri, Nov 20");
    expect(calls("dozoUsage/breakdown").map(([, input]) => input)).not.toContainEqual({
      by: "person",
    });

    answers["dozoUsage/scope"] = { person: true };
    queryClient.clear();
    await render(<DozoUsage />);
    await settle(() => expect(button("Person")).toBeDefined());
    act(() => button("Person")!.click());
    await settle(() => expect(text()).toContain("ada@example.test"));
  });

  it("shows the groupings it has, quietly, when the scope read fails", async () => {
    answers["dozoUsage/breakdown"] = [model];
    answers["dozoUsage/scope"] = new Error("Offline");
    await render(<DozoUsage />);
    await settle(() => expect(text()).toContain("fast-model"));
    expect(button("Day")).toBeDefined();
    expect(button("Person")).toBeUndefined();
    expect(text()).not.toContain("Offline");
    expect(container.querySelector("[role=alert]")).toBeNull();
  });

  it("hands the server's CSV to the share sheet, and says why when it cannot", async () => {
    answers["dozoUsage/breakdown"] = [model];
    answers["dozoUsage/csv"] = { csv: "group,calls\nfast-model,1200\n" };
    await render(<DozoUsage />);
    await settle(() => expect(ui.header?.action?.label).toBe("Export"));
    await act(async () => ui.header!.action!.onPress());
    await settle(() => expect(ui.share).toHaveBeenCalled());
    expect(ui.share.mock.lastCall![0]).toMatchObject({
      message: "group,calls\nfast-model,1200\n",
      // The person's own day, not UTC's.
      title: `usage-model-${dozoLocalDay(new Date())}.csv`,
    });

    answers["dozoUsage/csv"] = new Error("Not now");
    await act(async () => ui.header!.action!.onPress());
    await settle(() => expect(ui.alert).toHaveBeenCalledWith("Could not export", "Not now"));
  });

  it("offers no export with nothing to show, and says when the read fails", async () => {
    answers["dozoUsage/breakdown"] = new Error("Offline");
    await render(<DozoUsage />);
    await settle(() => expect(text()).toContain("Offline"));
    expect(ui.header?.action).toBeNull();
  });

  it("links the Usage row only once there is spend to group", () => {
    const open = vi.fn();
    expect(dozoUsageLink(null, open)).toEqual({});
    expect(dozoUsageLink({ models: [] } as never, open)).toEqual({});
    expect(dozoUsageLink({ models: [{}] } as never, open)).toEqual({
      accessibilityRole: "button",
      chevron: "right",
      onPress: open,
    });
  });
});

describe("commands on mobile", () => {
  const rules = [
    {
      id: "r1",
      botId: "b",
      botName: "Ada",
      words: ["cat", "notes"],
      cwd: "~/app",
      effect: "allow",
      computer: "user",
    },
    {
      id: "r2",
      botId: "b",
      botName: "Ada",
      words: ["make"],
      cwd: "",
      effect: "allow",
      computer: "user",
    },
  ];
  const menu = (title: string) => ui.menus.filter((entry) => entry.title === title).at(-1)!;

  it("shows the Commands row only while a command is always allowed", async () => {
    const open = vi.fn();
    answers["dozoCommandRules/list"] = [];
    await render(<DozoCommandsRow onPress={open} />);
    expect(text()).toBe("");
    queryClient.clear();
    answers["dozoCommandRules/list"] = rules;
    await render(<DozoCommandsRow key="again" onPress={open} />);
    await settle(() => expect(text()).toBe("Commands2"));
    act(() => button("Commands")!.click());
    expect(open).toHaveBeenCalledOnce();
  });

  it("lists each command with its bot and folder, and removes one", async () => {
    answers["dozoCommandRules/list"] = rules;
    await render(<DozoCommands />);
    await settle(() => expect(text()).toContain("cat notes"));
    expect(ui.header?.title).toBe("Commands");
    expect(text()).toContain("Ada, ~/app");
    expect(menu("cat notes").actions).toEqual([
      { id: "allow", title: "Allow", state: "on" },
      { id: "allow_prefix", title: "Allow with arguments", state: "off" },
      { id: "block", title: "Block", state: "off" },
      { id: "remove", title: "Remove", attributes: { destructive: true } },
    ]);

    answers["dozoCommandRules/remove"] = { ok: true };
    answers["dozoCommandRules/list"] = [rules[1]];
    await act(async () => ui.menus.find((menu) => menu.title === "cat notes")!.press("remove"));
    await settle(() => expect(text()).not.toContain("cat notes"));
    expect(calls("dozoCommandRules/remove")[0]![1]).toEqual({ id: "r1" });

    answers["dozoCommandRules/remove"] = new Error("Gone");
    await act(async () =>
      button("make")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
    );
    await settle(() => expect(ui.alert).toHaveBeenCalledWith("Could not remove rule", "Gone"));
  });

  it("marks arguments, names the bot's computer, and leaves both off a block", async () => {
    answers["dozoCommandRules/list"] = [
      { ...rules[0], effect: "allow_prefix", computer: "hosted" },
      { ...rules[1], cwd: "~/repo", effect: "block", computer: "hosted" },
    ];
    await render(<DozoCommands />);
    await settle(() => expect(text()).toContain("cat notes …"));
    expect(text()).toContain("Ada, ~/app, Bot computer");
    expect([...container.querySelectorAll("small")].map((entry) => entry.textContent)).toEqual([
      "Ada, ~/app, Bot computer",
      "Ada",
    ]);
    expect(menu("cat notes").actions.find((action) => action.state === "on")!.id).toBe(
      "allow_prefix",
    );
    expect(menu("make").actions.map((action) => [action.id, action.state])).toEqual([
      ["allow", "off"],
      ["block", "on"],
      ["remove", undefined],
    ]);
  });

  it("offers arguments only where a prefix rule is allowed, or already saved", async () => {
    answers["dozoCommandRules/list"] = [
      { ...rules[0], id: "a", words: ["bash", "-c"] },
      { ...rules[0], id: "b", words: ["sh", "-c"], effect: "allow_prefix" },
      { ...rules[0], id: "c", words: ["head", "notes"], cwd: ".ssh" },
    ];
    await render(<DozoCommands />);
    await settle(() => expect(text()).toContain("bash -c"));
    // A reader in a secret folder stays exact.
    expect(menu("head notes").actions.map((action) => action.id)).toEqual([
      "allow",
      "block",
      "remove",
    ]);
    expect(menu("bash -c").actions.map((action) => action.id)).toEqual([
      "allow",
      "block",
      "remove",
    ]);
    expect(menu("sh -c").actions.map((action) => action.id)).toEqual([
      "allow",
      "allow_prefix",
      "block",
      "remove",
    ]);
    expect(ui.a11y["bash -c"]!.names).toEqual(["allow:Allow", "block:Block", "remove:Remove"]);
  });

  it("offers only Block and Remove beside what a rule does while permanent approvals are off", async () => {
    answers["dozoCommandRules/list"] = [
      { ...rules[0], canAllow: false },
      { ...rules[1], effect: "block", canAllow: false },
    ];
    await render(<DozoCommands />);
    await settle(() => expect(text()).toContain("cat notes"));
    expect(menu("cat notes").actions.map((action) => action.id)).toEqual([
      "allow",
      "block",
      "remove",
    ]);
    expect(menu("make").actions.map((action) => action.id)).toEqual(["block", "remove"]);
  });

  it("changes what a rule does from its menu or its accessibility actions", async () => {
    answers["dozoCommandRules/list"] = rules;
    await render(<DozoCommands />);
    await settle(() => expect(text()).toContain("cat notes"));
    expect(ui.a11y["cat notes"]!.names).toEqual([
      "allow:Allow",
      "allow_prefix:Allow with arguments",
      "block:Block",
      "remove:Remove",
    ]);

    // Choosing what the rule already does sends nothing.
    await act(async () => menu("cat notes").press("allow"));
    expect(calls("dozoCommandRules/update")).toHaveLength(0);

    answers["dozoCommandRules/update"] = { ok: true };
    answers["dozoCommandRules/list"] = [{ ...rules[0], effect: "allow_prefix" }, rules[1]];
    await act(async () => menu("cat notes").press("allow_prefix"));
    await settle(() => expect(text()).toContain("cat notes …"));
    expect(calls("dozoCommandRules/update")[0]![1]).toEqual({ id: "r1", effect: "allow_prefix" });

    answers["dozoCommandRules/list"] = [rules[0], { ...rules[1], effect: "block" }];
    await act(async () => ui.a11y.make!.act("block"));
    await settle(() =>
      expect(menu("make").actions.find((action) => action.state === "on")!.id).toBe("block"),
    );
    expect(calls("dozoCommandRules/update")[1]![1]).toEqual({ id: "r2", effect: "block" });
  });

  it("holds the rule at its new effect while the change is in flight, then says when it fails", async () => {
    answers["dozoCommandRules/list"] = rules;
    await render(<DozoCommands />);
    await settle(() => expect(text()).toContain("cat notes"));
    const saving = deferred<unknown>();
    answers["dozoCommandRules/update"] = () => saving.promise;
    await act(async () => menu("cat notes").press("block"));
    expect(text()).toContain("cat notes");
    expect(text()).not.toContain("~/app");
    expect(container.querySelectorAll("[data-dimmed]")).toHaveLength(2);
    await act(async () => saving.reject(new Error("Refused")));
    await settle(() => expect(ui.alert).toHaveBeenCalledWith("Could not update rule", "Refused"));
    await settle(() => expect(text()).toContain("Ada, ~/app"));
  });
});

describe("general settings on mobile", () => {
  const checkbox = () => container.querySelector("input")!;

  const NIGHT = { startMinute: 1320, endMinute: 420, days: 127 };
  const MORNING = { startMinute: 360, endMinute: 600, days: 96 };
  /** Quiet hours read back as the last save left them. */
  const saving = () => {
    answers["dozoQuietHours/set"] = ({ ranges }: { ranges: unknown }) => {
      answers["dozoQuietHours/get"] = { hours: null, ranges };
      return { hours: null, ranges };
    };
  };
  const rangeMenu = (title: string) => ui.menus.filter((menu) => menu.title === title).at(-1)!;
  const sub = (actions: MenuAction[], id: string) =>
    actions.find((action) => action.id === id)!.subactions!;
  const dayActions = (menu: { actions: MenuAction[] }) => sub(sub(menu.actions, "days"), "each");
  const sets = () => calls("dozoQuietHours/set").map(([, input]) => input);
  const settled = () => settle(() => expect(checkbox().disabled).toBe(false));

  it("turns quiet hours on with the night and moves their start and end", async () => {
    answers["dozoQuietHours/get"] = { hours: null, ranges: [] };
    answers["audit/events"] = new Error("Forbidden");
    await render(<DozoGeneralRows />);
    await settle(() => expect(checkbox().disabled).toBe(false));
    expect(checkbox().checked).toBe(false);
    expect(text()).not.toContain("Activity");
    expect(text()).not.toContain("Add range");
    expect(button("Suggest")).toBeDefined();

    saving();
    await act(async () => checkbox().click());
    await settle(() => expect(text()).toContain("10:00 PM – 7:00 AMEvery day"));
    expect(sets()[0]).toEqual({ ranges: [NIGHT] });

    const range = rangeMenu("10:00 PM – 7:00 AM");
    // One range goes with the switch, not a Remove of its own.
    expect(range.actions.map((action) => action.id)).toEqual(["start", "end", "days"]);
    const start = sub(range.actions, "start");
    expect(start).toHaveLength(24);
    expect(start.find((action) => action.state === "on")!.title).toBe("10:00 PM");
    expect(start.find((action) => action.attributes?.disabled)!.title).toBe("7:00 AM");
    const end = sub(range.actions, "end");
    expect(end.find((action) => action.attributes?.disabled)!.title).toBe("10:00 PM");
    await act(async () => range.press("start:1380"));
    await settle(() => expect(text()).toContain("11:00 PM – 7:00 AM"));
    expect(sets()[1]).toEqual({ ranges: [{ ...NIGHT, startMinute: 1380 }] });
    await settled();
    await act(async () => rangeMenu("11:00 PM – 7:00 AM").press("end:480"));
    await settle(() => expect(text()).toContain("11:00 PM – 8:00 AM"));
    expect(sets()[2]).toEqual({ ranges: [{ ...NIGHT, startMinute: 1380, endMinute: 480 }] });
    expect(calls("dozoQuietHours/suggest")).toHaveLength(0);
  });

  it("keeps a start off the hour among the choices, and says when a change fails", async () => {
    answers["dozoQuietHours/get"] = {
      hours: null,
      ranges: [{ startMinute: 1350, endMinute: 420, days: 127 }],
    };
    answers["audit/events"] = new Error("Forbidden");
    await render(<DozoGeneralRows />);
    await settle(() => expect(text()).toContain("10:30 PM"));
    expect(sub(rangeMenu("10:30 PM – 7:00 AM").actions, "start")).toHaveLength(25);

    answers["dozoQuietHours/set"] = new Error("Try later");
    await act(async () => checkbox().click());
    await settle(() =>
      expect(ui.alert).toHaveBeenCalledWith("Couldn't update quiet hours", "Try later"),
    );
  });

  it("adds ranges up to four, removes one while there are more, and turns off", async () => {
    answers["dozoQuietHours/get"] = { hours: null, ranges: [NIGHT, MORNING, MORNING] };
    answers["audit/events"] = new Error("Forbidden");
    await render(<DozoGeneralRows />);
    await settle(() => expect(text()).toContain("6:00 AM – 10:00 AMWeekends"));
    expect(rangeMenu("10:00 PM – 7:00 AM").actions.at(-1)).toMatchObject({
      id: "remove",
      title: "Remove",
      attributes: { destructive: true },
    });

    saving();
    await act(async () => button("Add range")!.click());
    await settle(() => expect(button("Add range")).toBeUndefined());
    expect(sets()[0]).toEqual({ ranges: [NIGHT, MORNING, MORNING, NIGHT] });
    await settled();

    await act(async () => rangeMenu("6:00 AM – 10:00 AM").press("remove"));
    await settle(() => expect(button("Add range")).toBeDefined());
    expect(sets()[1]).toEqual({ ranges: [NIGHT, MORNING, NIGHT] });
    await settled();

    await act(async () => checkbox().click());
    await settle(() => expect(checkbox().checked).toBe(false));
    expect(sets()[2]).toEqual({ ranges: [] });
    expect(text()).not.toContain("10:00 PM");
  });

  it("saves what pushes do inside quiet hours on its own", async () => {
    answers["dozoQuietHours/get"] = { hours: null, ranges: [NIGHT], notifications: "wait" };
    answers["dozoQuietHours/set"] = { hours: null, ranges: [NIGHT], notifications: "silent" };
    answers["audit/events"] = new Error("Forbidden");
    await render(<DozoGeneralRows />);
    await settle(() => expect(text()).toContain("Wait until they end"));
    const menu = rangeMenu("Notifications during quiet hours");
    expect(menu.actions.map((action) => [action.id, action.state])).toEqual([
      ["wait", "on"],
      ["silent", "off"],
    ]);
    await act(async () => menu.press("silent"));
    expect(sets()).toEqual([{ notifications: "silent" }]);
  });

  it("sets how much this phone is pushed, by its token, and hides without one", async () => {
    answers["dozoQuietHours/get"] = { hours: null, ranges: [] };
    answers["dozoNotifyLevels/device/get"] = { level: "all" };
    answers["dozoNotifyLevels/device/set"] = { level: "needed" };
    answers["audit/events"] = new Error("Forbidden");
    await render(<DozoGeneralRows />);
    await settled();
    expect(text()).not.toContain("Notifications on this device");
    await render(null);
    ui.pushToken = "ExponentPushToken[phone]";
    queryClient.clear();
    try {
      await render(<DozoGeneralRows />);
      await settle(() => expect(text()).toContain("Notifications on this device"));
      const menu = rangeMenu("Notifications on this device");
      expect(menu.actions.map((action) => [action.id, action.state])).toEqual([
        ["all", "on"],
        ["needed", "off"],
        ["off", "off"],
      ]);
      await act(async () => menu.press("needed"));
      expect(calls("dozoNotifyLevels/device/set").map(([, input]) => input)).toEqual([
        { token: "ExponentPushToken[phone]", level: "needed" },
      ]);
      answers["dozoNotifyLevels/device/set"] = new Error("Refused");
      await act(async () => rangeMenu("Notifications on this device").press("off"));
      await settle(() => expect(ui.alert).toHaveBeenCalledWith("Could not save", "Refused"));
    } finally {
      ui.pushToken = null;
    }
  });

  it("picks the days by name or one by one, never none", async () => {
    answers["dozoQuietHours/get"] = { hours: null, ranges: [NIGHT] };
    answers["audit/events"] = new Error("Forbidden");
    await render(<DozoGeneralRows />);
    await settle(() => expect(text()).toContain("Every day"));
    const range = () => rangeMenu("10:00 PM – 7:00 AM");
    expect(sub(sub(range().actions, "days"), "named")).toMatchObject([
      { id: "days:ALL", title: "Every day", state: "on" },
      { id: "days:WEEKDAYS", title: "Weekdays", state: "off" },
      { id: "days:WEEKEND", title: "Weekends", state: "off" },
    ]);
    expect(dayActions(range()).map((day) => [day.title, day.state])).toEqual([
      ["Monday", "on"],
      ["Tuesday", "on"],
      ["Wednesday", "on"],
      ["Thursday", "on"],
      ["Friday", "on"],
      ["Saturday", "on"],
      ["Sunday", "on"],
    ]);

    saving();
    await act(async () => range().press("days:WEEKEND"));
    await settle(() => expect(text()).toContain("Weekends"));
    expect(sets()[0]).toEqual({ ranges: [{ ...NIGHT, days: 96 }] });
    await settled();

    await act(async () => range().press("day:6"));
    await settle(() => expect(text()).toContain("10:00 PM – 7:00 AMSat"));
    expect(sets()[1]).toEqual({ ranges: [{ ...NIGHT, days: 32 }] });
    await settled();

    // The last day left cannot be taken out.
    expect(dayActions(range())[5]).toMatchObject({ state: "on", attributes: { disabled: true } });
    await act(async () => range().press("day:5"));
    await act(() => flush());
    expect(sets()).toHaveLength(2);

    await act(async () => range().press("day:0"));
    await settle(() => expect(text()).toContain("Mon, Sat"));
    expect(sets()[2]).toEqual({ ranges: [{ ...NIGHT, days: 33 }] });
  });

  it("asks for a suggestion only when pressed, and saves it only when it is used", async () => {
    answers["dozoQuietHours/get"] = { hours: null, ranges: [] };
    answers["audit/events"] = new Error("Forbidden");
    answers["dozoQuietHours/suggest"] = { ranges: [NIGHT, MORNING] };
    await render(<DozoGeneralRows />);
    await settled();
    expect(calls("dozoQuietHours/suggest")).toHaveLength(0);

    await act(async () => button("Suggest")!.click());
    await settle(() => expect(ui.alert).toHaveBeenCalled());
    expect(calls("dozoQuietHours/suggest")).toHaveLength(1);
    const [title, message, choices] = ui.alert.mock.lastCall! as [
      string,
      string,
      { text: string; style?: string; onPress?: () => void }[],
    ];
    expect(title).toBe("Quiet hours");
    expect(message).toBe("10:00 PM – 7:00 AM, Every day\n6:00 AM – 10:00 AM, Weekends");
    expect(choices.map((choice) => choice.text)).toEqual(["Cancel", "Use"]);
    expect(choices[0]!.style).toBe("cancel");
    expect(calls("dozoQuietHours/set")).toHaveLength(0);

    // Cancel is the alert closing: nothing is saved.
    choices[0]!.onPress?.();
    await act(() => flush());
    expect(calls("dozoQuietHours/set")).toHaveLength(0);

    saving();
    await act(async () => choices[1]!.onPress!());
    await settle(() => expect(checkbox().checked).toBe(true));
    expect(sets()).toEqual([{ ranges: [NIGHT, MORNING] }]);
    expect(text()).toContain("6:00 AM – 10:00 AMWeekends");
  });

  it("says in one line when there is too little to suggest from, or the ask fails", async () => {
    answers["dozoQuietHours/get"] = { hours: null, ranges: [] };
    answers["audit/events"] = new Error("Forbidden");
    answers["dozoQuietHours/suggest"] = { ranges: null };
    await render(<DozoGeneralRows />);
    await settled();
    await act(async () => button("Suggest")!.click());
    await settle(() => expect(ui.alert).toHaveBeenCalledWith("Not enough activity yet."));
    expect(calls("dozoQuietHours/set")).toHaveLength(0);

    answers["dozoQuietHours/suggest"] = new Error("Offline");
    await act(async () => button("Suggest")!.click());
    await settle(() => expect(ui.alert).toHaveBeenCalledWith("Quiet hours", "Offline"));
    expect(calls("dozoQuietHours/set")).toHaveLength(0);
  });

  it("turns the daily digest on at eight in the first bot's chat, then moves it", async () => {
    answers["dozoQuietHours/get"] = { hours: null, ranges: [] };
    answers["audit/events"] = new Error("Forbidden");
    // A bot this person may only chat with cannot write it.
    answers["bots/list"] = [
      { id: "bot-0", name: "Zed", canEdit: false },
      { id: "bot-1", name: "Ada" },
      { id: "bot-2", name: "Bob" },
    ];
    answers["dozoDailyDigest/get"] = { digest: null };
    await render(<DozoGeneralRows />);
    const digest = () => container.querySelectorAll("input")[1]!;
    await settle(() => expect(digest().disabled).toBe(false));
    expect(digest().checked).toBe(false);
    expect(text()).not.toContain("Time");

    answers["dozoDailyDigest/set"] = ({ digest }: { digest: unknown }) => ({ digest });
    answers["dozoDailyDigest/get"] = { digest: { botId: "bot-1", botName: "Ada", minute: 480 } };
    await act(async () => digest().click());
    await settle(() => expect(text()).toContain("Time8:00 AM"));
    expect(text()).toContain("BotAda");
    expect(calls("dozoDailyDigest/set")[0]![1]).toEqual({
      digest: { botId: "bot-1", minute: 480 },
    });

    const bot = ui.menus.filter((menu) => menu.title === "Bot").at(-1)!;
    answers["dozoDailyDigest/get"] = { digest: { botId: "bot-2", botName: "Bob", minute: 480 } };
    await act(async () => bot.press("bot-2"));
    await settle(() => expect(text()).toContain("BotBob"));
    expect(calls("dozoDailyDigest/set")[1]![1]).toEqual({
      digest: { botId: "bot-2", minute: 480 },
    });

    const time = ui.menus.filter((menu) => menu.title === "Time").at(-1)!;
    expect(time.actions).toHaveLength(24);
    answers["dozoDailyDigest/get"] = { digest: { botId: "bot-2", botName: "Bob", minute: 1200 } };
    await act(async () => time.press("1200"));
    await settle(() => expect(text()).toContain("Time8:00 PM"));
    expect(calls("dozoDailyDigest/set")[2]![1]).toEqual({
      digest: { botId: "bot-2", minute: 1200 },
    });
  });

  it("keeps a digest from another Space, and says when a change fails", async () => {
    answers["dozoQuietHours/get"] = { hours: null, ranges: [] };
    answers["audit/events"] = new Error("Forbidden");
    answers["bots/list"] = [{ id: "bot-1", name: "Ada" }];
    answers["dozoDailyDigest/get"] = { digest: { botId: "bot-9", botName: "Cy", minute: 510 } };
    await render(<DozoGeneralRows />);
    await settle(() => expect(text()).toContain("BotCy"));
    expect(text()).toContain("Time8:30 AM");
    expect(ui.menus.filter((menu) => menu.title === "Time").at(-1)!.actions).toHaveLength(25);

    answers["dozoDailyDigest/set"] = new Error("Try later");
    await act(async () => container.querySelectorAll("input")[1]!.click());
    await settle(() =>
      expect(ui.alert).toHaveBeenCalledWith("Couldn't update the daily digest", "Try later"),
    );
  });

  it("shows no digest switch while this Space has no bot", async () => {
    answers["dozoQuietHours/get"] = { hours: null, ranges: [] };
    answers["audit/events"] = new Error("Forbidden");
    answers["bots/list"] = [];
    answers["dozoDailyDigest/get"] = { digest: null };
    await render(<DozoGeneralRows />);
    await settle(() => expect(calls("bots/list")).toHaveLength(1));
    await act(() => flush());
    expect(text()).not.toContain("Daily digest");
  });

  it("shows no time for a schedule edited in the Routines list", async () => {
    answers["dozoQuietHours/get"] = { hours: null, ranges: [] };
    answers["audit/events"] = new Error("Forbidden");
    answers["bots/list"] = [{ id: "bot-1", name: "Ada" }];
    answers["dozoDailyDigest/get"] = { digest: { botId: "bot-1", botName: "Ada", minute: null } };
    await render(<DozoGeneralRows />);
    await settle(() => expect(container.querySelectorAll("input")[1]?.checked).toBe(true));
    expect(text()).not.toContain("BotAda");
    const time = ui.menus.filter((menu) => menu.title === "Time").at(-1)!;
    expect(time.actions.some((action) => action.state === "on")).toBe(false);
  });

  it("offers Activity to those who may read the log, and lists it a page at a time", async () => {
    answers["dozoQuietHours/get"] = { hours: null, ranges: [] };
    const event = (id: string, extra = {}) => ({
      id,
      createdAt: "2026-11-20T10:00:00.000Z",
      organizationId: "o",
      spaceId: null,
      spaceName: "Home",
      actorType: "user",
      actorId: "u",
      actorLabel: "Ada",
      action: "auth.sign_in",
      targetType: null,
      targetId: null,
      targetLabel: null,
      outcome: "success",
      runId: null,
      ...extra,
    });
    answers["audit/events"] = ({ cursor }: { cursor?: string }) =>
      cursor
        ? { events: [event("e3", { action: "custom.thing" })], nextCursor: null }
        : {
            events: [
              event("e1"),
              event("e2", { action: "device.added", targetLabel: "Phone", outcome: "denied" }),
            ],
            nextCursor: "e2",
          };
    await render(<DozoGeneralRows />);
    await settle(() => expect(button("Activity")).toBeDefined());
    act(() => button("Activity")!.click());
    expect(ui.push).toHaveBeenCalledWith("/dozo-activity");

    await render(<DozoActivity />);
    await settle(() => expect(text()).toContain("Signed in"));
    expect(ui.header?.title).toBe("Activity");
    expect(text()).toContain("Changed devices Phone");
    expect(text()).toContain("Ada, Home, Denied, ");
    act(() => button("Load older")!.click());
    await settle(() => expect(text()).toContain("custom.thing"));
    expect(button("Load older")).toBeUndefined();
    expect(calls("audit/events").map(([, input]) => input)).toContainEqual({
      limit: 30,
      cursor: "e2",
    });
  });

  it("opens Access tokens, and Send feedback only where the server takes feedback", async () => {
    answers["dozoQuietHours/get"] = { hours: null, ranges: [] };
    answers["audit/events"] = new Error("Forbidden");
    answers["dozoFeedback/status"] = { mode: null };
    await render(<DozoGeneralRows />);
    await settle(() => expect(button("Access tokens")).toBeDefined());
    expect(button("Send feedback")).toBeUndefined();
    act(() => button("Access tokens")!.click());
    expect(ui.push).toHaveBeenCalledWith("/dozo-access-tokens");

    queryClient.clear();
    answers["dozoFeedback/status"] = { mode: "send" };
    await render(<DozoGeneralRows key="again" />);
    await settle(() => expect(button("Send feedback")).toBeDefined());
    act(() => button("Send feedback")!.click());
    expect(ui.push).toHaveBeenCalledWith("/dozo-feedback");
  });

  it("says when the log is empty or an older page fails", async () => {
    answers["audit/events"] = ({ cursor }: { cursor?: string }) => {
      if (cursor) throw new Error("Offline");
      return { events: [], nextCursor: "next" };
    };
    await render(<DozoActivity />);
    await settle(() => expect(text()).toContain("No activity yet"));
    await act(async () => button("Load older")!.click());
    await settle(() => expect(text()).toContain("Couldn't load more"));
  });

  it("names an action by its family, else not at all", () => {
    expect(dozoActivityAction("credential.deleted")?.message).toBe("Removed a credential");
    expect(dozoActivityAction("space.renamed")?.message).toBe("Changed a space");
    expect(dozoActivityAction("other")).toBeNull();
  });
});

describe("the model pool on mobile", () => {
  const pool = (connection: object | null) => ({
    connections: connection ? [{ credentialId: "c1", pooled: false, ...connection }] : [],
  });

  it("shows nothing where the server offers no pool", async () => {
    answers["dozoModelPool/get"] = pool(null);
    await render(<DozoModelPoolSwitch credentialId="c1" />);
    expect(text()).toBe("");
  });

  it("pools the provider's connections, and reads the pool again on a roster signal", async () => {
    answers["dozoModelPool/get"] = pool({});
    await render(<DozoModelPoolSwitch credentialId="c1" />);
    await settle(() => expect(text()).toBe("Use the next connection when one runs out"));
    answers["dozoModelPool/set"] = pool({ pooled: true });
    answers["dozoModelPool/get"] = pool({ pooled: true });
    await act(async () => container.querySelector("input")!.click());
    await settle(() => expect(container.querySelector("input")!.checked).toBe(true));
    expect(calls("dozoModelPool/set")[0]![1]).toEqual({ credentialId: "c1", pooled: true });

    const before = calls("dozoModelPool/get").length;
    await act(async () => {
      for (const read of ui.rosterReads) await read();
    });
    expect(calls("dozoModelPool/get").length).toBeGreaterThan(before);

    answers["dozoModelPool/set"] = new Error("Refused");
    await act(async () => container.querySelector("input")!.click());
    await settle(() => expect(ui.alert).toHaveBeenCalledWith("Could not save", "Refused"));
  });

  it("says when a resting connection opens, with its day when that is not today", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 20, 9, 0));
    answers["dozoModelPool/get"] = pool({
      pooled: true,
      opensAt: new Date(2026, 10, 20, 14, 5).toISOString(),
    });
    await render(<DozoModelPoolSwitch credentialId="c1" />);
    await settle(() => expect(text()).toContain("Opens at 2:05 PM"));

    queryClient.clear();
    answers["dozoModelPool/get"] = pool({
      pooled: true,
      opensAt: new Date(2026, 10, 22, 8, 0).toISOString(),
    });
    await render(<DozoModelPoolSwitch key="later" credentialId="c1" />);
    await settle(() => expect(text()).toContain("Opens at Nov 22, 8:00 AM"));

    queryClient.clear();
    answers["dozoModelPool/get"] = pool({
      pooled: true,
      opensAt: new Date(2026, 10, 20, 8, 0).toISOString(),
    });
    await render(<DozoModelPoolSwitch key="past" credentialId="c1" />);
    await settle(() => expect(text()).toBe("Use the next connection when one runs out"));
  });
});

describe("a bot's notifications on mobile", () => {
  it("narrows the bot to when it needs you, and reads again on a roster signal", async () => {
    answers["dozoNotifyLevels/bot/get"] = { neededOnly: false };
    await render(<DozoBotNotifyRow botId="bot-1" />);
    await settle(() => expect(text()).toBe("Only when I'm needed"));
    answers["dozoNotifyLevels/bot/set"] = { neededOnly: true };
    answers["dozoNotifyLevels/bot/get"] = { neededOnly: true };
    await act(async () => container.querySelector("input")!.click());
    await settle(() => expect(container.querySelector("input")!.checked).toBe(true));
    expect(calls("dozoNotifyLevels/bot/set")[0]![1]).toEqual({ botId: "bot-1", neededOnly: true });

    const before = calls("dozoNotifyLevels/bot/get").length;
    await act(async () => {
      for (const read of ui.rosterReads) await read();
    });
    expect(calls("dozoNotifyLevels/bot/get").length).toBeGreaterThan(before);

    answers["dozoNotifyLevels/bot/set"] = new Error("Refused");
    await act(async () => container.querySelector("input")!.click());
    await settle(() => expect(ui.alert).toHaveBeenCalled());
  });
});

// Several approval cards answered, and several rules changed, at once (brand.json).
describe("several at once on mobile", () => {
  const bulkRules = () =>
    vi.importActual<typeof import("../components/dozo-bulk-rules")>(
      "../components/dozo-bulk-rules",
    );
  const menu = (title: string) => ui.menus.filter((entry) => entry.title === title).at(-1)!;
  const pick = (title: string, id: string) =>
    act(async () => {
      menu(title).press(id);
      await flush();
    });
  const confirmRemove = () =>
    act(async () => {
      const [, , choices] = ui.alert.mock.lastCall as [
        string,
        string,
        { style: string; onPress?: () => void }[],
      ];
      choices.find((choice) => choice.style === "destructive")!.onPress!();
      await flush();
    });
  const disabled = (title: string) =>
    menu(title)
      .actions.filter((action) => action.attributes?.disabled)
      .map((action) => action.id);
  const press = (label: string) => act(async () => button(label)!.click());

  const card = (id: string, runId: string, actions = ["allow", "always", "deny"]) =>
    ({
      id,
      runId,
      role: "assistant",
      blocks: [
        {
          kind: "ask",
          text: `Send ${id}?`,
          approvalEffectId: `effect-${id}`,
          status: "pending",
          actions: actions.map((action) => ({ id: action, label: action })),
        },
      ],
    }) as unknown as MobileMessage;
  const snap = (runs: string[], messages: MobileMessage[], userId = "me") =>
    ({
      messages,
      run: null,
      activeRuns: runs.map((id) => ({ id, userId, status: "waiting_input" })),
    }) as unknown as MobileSnapshot;
  const rules = [
    { id: "r1", effect: "require_approval", matchKind: "site", matchValue: "example.com" },
    { id: "r2", effect: "deny", matchKind: "site", matchValue: "example.org" },
  ] as never[];

  it("offers on another member's card only what the server takes, and tells a refusal apart", async () => {
    const answer = vi.fn(async (message: MobileMessage, _choice: string) => {
      if (message.id === "b") throw Object.assign(new Error("answered"), { code: "CONFLICT" });
      if (message.id === "c") throw Object.assign(new Error("refused"), { code: "FORBIDDEN" });
    });
    const messages = [card("a", "run-a"), card("b", "run-b"), card("c", "run-c")];
    // The Space's owner: the server takes only these answers on the member's card (run-c).
    const chat = {
      messages,
      run: null,
      activeRuns: [
        { id: "run-a", userId: "me", status: "waiting_input" },
        { id: "run-b", userId: "me", status: "waiting_input" },
        { id: "run-c", userId: "member", status: "waiting_input" },
      ],
      viewerAnswersApprovals: true,
      othersCardAnswers: ["allow", "deny"],
    } as unknown as MobileSnapshot;
    await render(
      <DozoBulkApprovals chat="one" snap={chat} userId="me" readOnly={false} answer={answer} />,
    );
    await press("Answer several");
    expect(text()).toContain("3 selected");
    expect(disabled("Answer")).toEqual(["always"]);
    await pick("Answer", "allow");
    await settle(() => expect(ui.alert).toHaveBeenCalled());
    expect(answer.mock.calls.map(([message, choice]) => [message.id, choice])).toEqual([
      ["a", "allow"],
      ["b", "allow"],
      ["c", "allow"],
    ]);
    expect(ui.alert).toHaveBeenCalledWith("1 done\n1 was no longer waiting\n1 was refused");
    expect(text()).not.toContain("selected");
  });

  it("ticks rows off and on, disables what not all of them offer, and closes", async () => {
    const answer = vi.fn(async () => {});
    const messages = [card("a", "run-a"), card("b", "run-b", ["allow", "deny"])];
    const chat = snap(["run-a", "run-b"], messages);
    await render(
      <DozoBulkApprovals chat="one" snap={chat} userId="me" readOnly={false} answer={answer} />,
    );
    await press("Answer several");
    expect(disabled("Answer")).toEqual(["always"]);
    await press("2 selected");
    expect(disabled("Answer")).toEqual(["allow", "always", "deny"]);
    await press("0 selected");
    await press("Send a?");
    expect(button("Send a?")!.getAttribute("data-checked")).toBe("false");
    await press("Send a?");
    await press("Send a?");
    expect(text()).toContain("1 selected");
    expect(disabled("Answer")).toEqual(["always"]);
    await pick("Answer", "deny");
    await settle(() => expect(ui.haptic).toHaveBeenCalled());
    expect(answer).toHaveBeenCalledWith(messages[1], "deny");
    await press("Answer several");
    await press("Cancel");
    expect(text()).not.toContain("selected");
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it("shows the batch running, and a batch where nothing went through", async () => {
    const pending = deferred<void>();
    const answer = vi.fn(async (message: MobileMessage) => {
      if (message.id === "a") await pending.promise;
      throw new Error("offline");
    });
    const chat = snap(["run-a", "run-b"], [card("a", "run-a"), card("b", "run-b")]);
    await render(
      <DozoBulkApprovals chat="one" snap={chat} userId="me" readOnly={false} answer={answer} />,
    );
    await press("Answer several");
    await pick("Answer", "allow");
    expect(text()).toContain("busy");
    await act(async () => {
      pending.resolve();
      await flush();
    });
    await settle(() => expect(ui.alert).toHaveBeenCalledWith("2 could not be changed"));
  });

  it("closes with the last card and with its chat, and does not open again by itself", async () => {
    const answer = vi.fn();
    const two = snap(["run-a", "run-b"], [card("a", "run-a"), card("b", "run-b")]);
    const show = (chat: string, shown: MobileSnapshot) =>
      render(
        <DozoBulkApprovals chat={chat} snap={shown} userId="me" readOnly={false} answer={answer} />,
      );
    await show("one", two);
    await press("Answer several");
    await show("one", snap([], []));
    expect(text()).toBe("");
    await show("one", two);
    expect(text()).toBe("Answer several");
    await press("Answer several");
    expect(text()).toContain("2 selected");
    await show("two", snap(["run-c", "run-d"], [card("c", "run-c"), card("d", "run-d")]));
    expect(text()).toBe("Answer several");
  });

  it("stays out of the way with one waiting card, in a read-only chat, or before the chat loads", async () => {
    const answer = vi.fn();
    const two = snap(["run-a", "run-b"], [card("a", "run-a"), card("b", "run-b")]);
    await render(
      <DozoBulkApprovals
        chat="one"
        snap={snap(["run-a"], [card("a", "run-a")])}
        userId="me"
        readOnly={false}
        answer={answer}
      />,
    );
    expect(text()).toBe("");
    await render(<DozoBulkApprovals chat="one" snap={two} userId="me" readOnly answer={answer} />);
    expect(text()).toBe("");
    await render(
      <DozoBulkApprovals chat="one" snap={null} userId="me" readOnly={false} answer={answer} />,
    );
    expect(text()).toBe("");
    const noRuns = { messages: [card("a", "run-a"), card("b", "run-b")], run: null };
    await render(
      <DozoBulkApprovals
        chat="one"
        snap={noRuns as never}
        userId="me"
        readOnly={false}
        answer={answer}
      />,
    );
    expect(text()).toBe("");
    const single = {
      messages: [card("a", "run-a"), card("b", "run-a")],
      run: { id: "run-a", status: "waiting_input", userId: "me" },
    } as unknown as MobileSnapshot;
    await render(
      <DozoBulkApprovals chat="one" snap={single} userId="me" readOnly={false} answer={answer} />,
    );
    expect(text()).toBe("Answer several");
  });

  it("sets several rules, each with its own save, and removes them", async () => {
    const { DozoBulkApprovalRules } = await bulkRules();
    const target = { scope: "space", spaceId: "space" } as const;
    await render(<DozoBulkApprovalRules target={target} rules={rules} queryKey={["rules"]} />);
    await press("Select");
    await pick("Edit", "deny");
    await settle(() => expect(ui.haptic).toHaveBeenCalled());
    expect(calls("approvalRules/set").map(([, input]) => input)).toEqual([
      { scope: "space", effect: "deny", matchKind: "site", matchValue: "example.com" },
    ]);
    await press("Select");
    await pick("Edit", "remove");
    // Nothing is removed until the alert is answered.
    expect(ui.alert).toHaveBeenLastCalledWith("Remove", "2 selected", expect.any(Array));
    expect(calls("approvalRules/remove")).toHaveLength(0);
    await confirmRemove();
    await settle(() => expect(calls("approvalRules/remove")).toHaveLength(2));
    expect(calls("approvalRules/remove").map(([, input]) => input)).toEqual([
      { scope: "space", id: "r1" },
      { scope: "space", id: "r2" },
    ]);
  });

  it("offers Select only once there are two rules, closes untouched, and changes several commands", async () => {
    const { DozoBulkApprovalRules, DozoBulkCommandRules } = await bulkRules();
    const account = { scope: "account" } as const;
    await render(<DozoBulkApprovalRules target={account} rules={null} queryKey={["rules"]} />);
    expect(text()).toBe("");
    await render(<DozoBulkCommandRules rules={[]} queryKey={["commands"]} />);
    expect(text()).toBe("");
    await render(<DozoBulkApprovalRules target={account} rules={rules} queryKey={["rules"]} />);
    await press("Select");
    expect(text()).toContain("example.org");
    await press("Cancel");
    expect(text()).not.toContain("example.org");

    let first = true;
    answers["dozoCommandRules/update"] = () => {
      if (!first) return { ok: true };
      first = false;
      throw new Error("offline");
    };
    const commands = [
      { id: "c1", botName: "Chef", words: ["ls"], cwd: "", effect: "allow" },
      { id: "c2", botName: "Chef", words: ["git", "status"], cwd: "", effect: "allow" },
    ] as never[];
    await render(<DozoBulkCommandRules rules={commands} queryKey={["commands"]} />);
    await press("Select");
    expect(text()).toContain("git status");
    await pick("Edit", "block");
    await settle(() => expect(ui.alert).toHaveBeenCalledWith("1 done\n1 could not be changed"));
    expect(calls("dozoCommandRules/update").map(([, input]) => input)).toEqual([
      { id: "c1", effect: "block" },
      { id: "c2", effect: "block" },
    ]);
    await press("Select");
    await pick("Edit", "remove");
    await confirmRemove();
    await settle(() => expect(calls("dozoCommandRules/remove")).toHaveLength(2));
    expect(calls("dozoCommandRules/remove").at(-1)![1]).toEqual({ id: "c2" });

    // Permanent approvals are off: only Block and Remove are left.
    const blockable = commands.map((rule) => ({ ...(rule as object), canAllow: false })) as never[];
    await render(<DozoBulkCommandRules rules={blockable} queryKey={["commands"]} />);
    await press("Select");
    const edit = ui.menus.filter((menu) => menu.title === "Edit").at(-1)!;
    expect(edit.actions.map((action) => action.id)).toEqual(["block", "remove"]);
  });
});

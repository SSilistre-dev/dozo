// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, createElement, useEffect } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import RoutineDetail from "../../app/routine";
import { accountRpcQuery, queryClient } from "../query/query";

const state = vi.hoisted(() => ({
  useBotRoutines: vi.fn(),
  saveBotRoutine: vi.fn(),
  removeBotRoutine: vi.fn(),
  back: vi.fn(),
  alert: vi.fn(),
  blur: undefined as (() => void) | undefined,
  hardwareBack: undefined as (() => boolean) | undefined,
  params: { botId: "bot-1" },
}));
const element =
  (tag: string) =>
  ({ children }: { children?: ReactNode }) =>
    createElement(tag, null, children);

vi.mock("./routine-store", () => ({
  useBotRoutines: state.useBotRoutines,
  saveBotRoutine: state.saveBotRoutine,
  removeBotRoutine: state.removeBotRoutine,
  setRoutineActive: vi.fn(),
}));
vi.mock("../native/native-controls", () => ({ iosAtLeast: () => false }));
vi.mock("../api/api", () => ({
  captureApiRequestContext: async () => ({
    apiBase: "http://api.test",
    headers: {},
    sessionGeneration: 1,
    selectionGeneration: 0,
  }),
  rpc: async (method: string) => {
    if (method === "me") return { timezone: "Pacific/Auckland" };
    if (method === "messaging/status") return { identities: [], providers: [] };
    if (method === "messaging/installations/list") return { installations: [] };
    throw new Error(`Unexpected request: ${method}`);
  },
  currentApiBase: () => "http://api.test",
  selectedSpaceId: () => "space-1",
}));
vi.mock("../api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../native/native", () => ({ native: {}, useMobileTokens: () => ({}) }));
vi.mock("../layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("../api/user-error", () => ({
  errorText: (cause: unknown, fallback: string) =>
    cause instanceof Error && cause.message ? cause.message : fallback,
}));
vi.mock("../../components/settings/settings-group", () => ({
  SettingsGroup: ({ children, footer }: { children?: ReactNode; footer?: string }) =>
    createElement("div", null, children, footer ? createElement("p", null, footer) : null),
  SettingsLabel: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
  SettingsInputRow: (props: { accessibilityLabel: string; onChangeText: (text: string) => void }) =>
    createElement(
      "button",
      { type: "button", onClick: () => props.onChangeText("Daily report") },
      `Type ${props.accessibilityLabel}`,
    ),
  SettingsRow: ({
    title,
    value,
    onPress,
    trailing,
  }: {
    title: string;
    value?: string;
    onPress?: () => void;
    trailing?: ReactNode;
  }) => [
    createElement("button", { key: "row", type: "button", onClick: onPress }, title, value),
    trailing,
  ],
  SettingsSwitch: () => null,
}));
vi.mock("../../components/ui/menu-picker", () => ({
  MenuPickerMenu: ({
    choices,
    onChange,
    children,
  }: {
    choices: Array<{ key: string; label: string }>;
    onChange: (key: string) => void;
    children?: ReactNode;
  }) => [
    children,
    ...choices.map((choice) =>
      createElement(
        "button",
        { key: choice.key, type: "button", onClick: () => onChange(choice.key) },
        choice.label,
      ),
    ),
  ],
}));
vi.mock("../../components/thread/routine-event-row", () => ({
  WebhookKeyButton: () => createElement("span", null, "Show webhook key"),
}));
vi.mock("../../components/ui/growing-text-input", () => ({
  GrowingTextInput: (props: { label: string; onChangeText: (text: string) => void }) =>
    createElement(
      "button",
      { type: "button", onClick: () => props.onChangeText("Summarize the day.") },
      `Type ${props.label}`,
    ),
}));
vi.mock("../../components/routines/routine-end-date", () => ({ RoutineEndDate: () => null }));
vi.mock("../../components/routines/routine-email-trigger", () => ({
  RoutineEmailTrigger: () => null,
}));
vi.mock("../../components/bots/bot-email", () => ({
  useBotEmail: () => ({ address: null, ownerDomain: "", setAddress: () => undefined }),
  useBotEmailRows: () => [],
}));
vi.mock("../../components/routines/routine-schedule-editor", () => ({
  RoutineScheduleEditor: () => null,
}));
vi.mock("../../components/native/glass-icon-button", () => ({ GlassIconButton: () => null }));
vi.mock("../../components/native/native-action-button", () => ({
  NativeActionButton: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress: () => void;
  }) => createElement("button", { type: "button", disabled, onClick: onPress }, label),
}));
vi.mock("../../components/routines/routine-run-history", () => ({ RoutineRunHistory: () => null }));
vi.mock("expo-router", () => ({
  Stack: {
    Screen: ({ options }: { options?: { headerRight?: () => ReactNode } }) =>
      options?.headerRight?.() ?? null,
  },
  useLocalSearchParams: () => state.params,
  // Screen reads refetch on focus too; only the effect that cleans up on blur is kept.
  useFocusEffect: (effect: () => (() => void) | undefined) =>
    useEffect(() => {
      const blur = effect();
      if (blur) state.blur = blur;
      return blur;
    }, [effect]),
  useRouter: () => ({ push: vi.fn(), back: state.back }),
}));
vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  Alert: { alert: state.alert },
  AppState: { currentState: "active", addEventListener: () => ({ remove: vi.fn() }) },
  BackHandler: {
    addEventListener: (_: string, handler: () => boolean) => {
      state.hardwareBack = handler;
      return { remove: vi.fn() };
    },
  },
  ScrollView: (props: { children?: ReactNode }) => element("div")(props),
  View: (props: { children?: ReactNode }) => element("div")(props),
  Text: (props: { children?: ReactNode }) => element("span")(props),
}));

let root: Root;
let container: HTMLDivElement;

// Runs on the branded tree, where anchored rules keep Save off without a trigger and say why.

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await queryClient.fetchQuery(accountRpcQuery("me"));
  state.saveBotRoutine.mockReset().mockImplementation(async () => ({ id: "routine-2" }));
  state.useBotRoutines.mockReset().mockReturnValue({ routines: [], failedSinceShown: false });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(RoutineDetail)));
});

afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
  container.remove();
  vi.unstubAllGlobals();
});

const button = (label: string) =>
  [...container.querySelectorAll("button")].find((node) => node.textContent === label);
async function press(label: string) {
  expect(button(label)).toBeDefined();
  await act(async () => button(label)?.click());
}
const footer = () => [...container.querySelectorAll("p")].map((node) => node.textContent);

it("keeps Save off on a named new routine until a trigger is chosen, and says why", async () => {
  expect(footer()).toEqual(["Choose a trigger"]);
  await press("Type Name");
  await press("Type Instruction");
  expect(button("Save")?.disabled).toBe(true);
  expect(footer()).toEqual(["Choose a trigger"]);
  await press("On a schedule");
  expect(footer()).toEqual([]);
  expect(button("Save")?.disabled).toBe(false);
  await press("Save");
  expect(state.saveBotRoutine).toHaveBeenCalledWith(
    "bot-1",
    {
      create: expect.objectContaining({
        name: "Daily report",
        crons: [expect.any(String)],
        timezone: "Pacific/Auckland",
      }),
    },
    { addsWebhook: false },
  );
});

it("counts a space event still waiting for its topic as a chosen trigger", async () => {
  await press("Type Name");
  await press("Type Instruction");
  await press("Space event");
  expect(footer()).toEqual([]);
  await press("Save");
  expect(container.textContent).toContain("Enter a valid event topic.");
  expect(state.saveBotRoutine).not.toHaveBeenCalled();
});

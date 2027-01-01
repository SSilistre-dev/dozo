// @vitest-environment jsdom

import type { ComponentProps, ReactNode, Ref } from "react";
import { act, createContext, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as Api from "./api/api";
import type { MobileMessage } from "./api/mobile-types";

type Surface = {
  accessible?: boolean;
  accessibilityLabel?: string;
  accessibilityActions?: { name: string; label: string }[];
  onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
  onLongPress?: () => void;
  pointerEvents?: string;
  children?: ReactNode;
};

const { platform, surfaces } = vi.hoisted(() => ({
  platform: { OS: "ios", select: (options: { ios?: unknown }) => options.ios },
  surfaces: [] as Surface[],
}));

vi.mock("react-native", async () => {
  const { createElement, useImperativeHandle } = await import("react");
  const flatten = (style: unknown): Record<string, unknown> =>
    Array.isArray(style)
      ? Object.assign({}, ...style.map(flatten))
      : ((style as Record<string, unknown>) ?? {});
  const element =
    (tag: string) =>
    ({
      children,
      style,
      onPress,
      onLongPress,
      numberOfLines,
      accessibilityState,
      accessibilityRole,
      accessibilityLabel,
      ref,
      ...access
    }: Surface & {
      style?: unknown;
      onPress?: () => void;
      numberOfLines?: number;
      accessibilityState?: { expanded?: boolean; disabled?: boolean };
      accessibilityRole?: string;
      ref?: Ref<unknown>;
    }) => {
      surfaces.push({ ...access, children, accessibilityLabel, onLongPress });
      useImperativeHandle(ref, () => ({
        measureInWindow: (done: (...values: number[]) => void) => done(0, 100, 300, 200),
      }));
      return createElement(
        tag,
        {
          "data-style": JSON.stringify(
            flatten(typeof style === "function" ? style({ pressed: false }) : style),
          ),
          "data-number-of-lines": numberOfLines,
          "data-group": access.accessible || undefined,
          "aria-expanded": accessibilityState?.expanded,
          "aria-disabled": accessibilityState?.disabled,
          role: accessibilityRole,
          "aria-label": accessibilityLabel,
          onClick: onPress,
          onContextMenu: onLongPress,
        },
        children,
      );
    };
  return {
    Alert: { alert: vi.fn() },
    Appearance: { getColorScheme: () => "light", addChangeListener: () => ({ remove() {} }) },
    Linking: { openURL: vi.fn().mockResolvedValue(undefined) },
    Platform: platform,
    Pressable: element("button"),
    StyleSheet: { create: <T,>(styles: T) => styles },
    Text: element("span"),
    TextInput: element("input"),
    View: element("div"),
    useWindowDimensions: () => ({ width: 393, height: 852, scale: 1, fontScale: 1 }),
  };
});

vi.mock("react-native-reanimated", async () => {
  const { View } = await import("react-native");
  return {
    default: { View },
    useAnimatedStyle: (style: () => unknown) => style(),
    useReducedMotion: () => true,
    useSharedValue: (value: number) => ({ value }),
    withTiming: (value: number) => value,
  };
});

vi.mock("expo-secure-store", () => ({}));
vi.mock("../components/thread/routine-event-row", () => ({ RoutineEventRows: () => null }));
vi.mock("./notifications/live-notifications", () => ({ resumeLiveNotifications: vi.fn() }));
vi.mock("./api/network-cache", () => ({ clearNetworkCache: vi.fn() }));
vi.mock("./artifacts/artifact-open", () => ({ openMobileArtifact: vi.fn() }));

vi.mock("./native/native", () => ({
  native: { fill: "fill", fillPressed: "fill-pressed" },
  useMobileTokens: () => ({}),
  useResolvedAppearance: () => "light",
}));

vi.mock("@rakazo/chat-ui/native", () => ({
  MarkdownLongPressContext: createContext(undefined),
  ChatMarkdown: ({ children }: { children: string }) => <p>{children}</p>,
  withBlockMentions: <T,>(blocks: T) => blocks,
  useNativeLinkConfirm: () => vi.fn(),
}));

vi.mock("../components/messages/message-caption", () => ({
  MessageCaption: ({ text }: { text: string }) => <span data-caption>{text}</span>,
}));
vi.mock("../components/bots/bot-avatar", () => ({ BotAvatar: () => <i /> }));
vi.mock("../components/native/native-symbol", () => ({
  NativeSymbol: ({ ios }: { ios: string }) => <i data-symbol={ios} />,
}));
vi.mock("../components/native/native-action-button", () => ({
  NativeActionButton: ({
    label,
    onPress,
    disabled,
    selected,
  }: {
    label: string;
    onPress?: () => void;
    disabled?: boolean;
    selected?: boolean;
  }) => (
    <button
      type="button"
      onClick={onPress}
      disabled={disabled}
      aria-pressed={selected || undefined}
    >
      {label}
    </button>
  ),
}));
// Cards this file doesn't exercise; each has its own tests.
vi.mock("../components/thread/ask-block", () => ({ AskBlock: () => null }));
vi.mock("../components/cards/AppConnectCard", () => ({ AppConnectCard: () => null }));
vi.mock("../components/media/audio-attachment", () => ({ AudioAttachment: () => null }));
vi.mock("../components/cards/ChoiceCard", () => ({ ChoiceCard: () => null }));
vi.mock("../components/cards/ImportSetupCard", () => ({ ImportSetupCard: () => null }));
vi.mock("../components/cards/ComputerCard", () => ({ ComputerCard: () => null }));
vi.mock("../components/cards/McpApprovalCard", () => ({ McpApprovalCard: () => null }));
vi.mock("../components/cards/PhoneCallCard", () => ({ PhoneCallCard: () => null }));
vi.mock("./pages/page-card", () => ({ PageCard: () => null }));
vi.mock("../components/messages/chart-card", () => ({ ChartCard: () => null }));
vi.mock("../components/thread/mcp-app-card", () => ({ McpAppCard: () => null }));
vi.mock("../components/media/inline-image-attachment", () => ({
  InlineImageAttachment: ({ name, onOpen }: { name: string; onOpen: () => void }) => (
    <button type="button" aria-label={name} onClick={onOpen} />
  ),
}));
vi.mock("../components/cards/change-undo", () => ({
  ChangeUndo: () => null,
  isUndoableChange: () => false,
}));

vi.mock("./api/api", async (original) => ({
  ...(await original<typeof Api>()),
  rpc: vi.fn(async () => ({ ok: true })),
  currentApiBase: () => "http://api.test",
  selectedSpaceId: () => "space-1",
  captureApiRequestContext: async () => ({
    apiBase: "http://api.test",
    sessionGeneration: 1,
    headers: { "x-rakazo-space-id": "space-1" },
  }),
}));
vi.mock("./api/session", () => ({ currentSessionGeneration: () => 1 }));

import { Alert } from "react-native";
import { MessageTextCard } from "../components/messages/message-text-card";
import {
  dozoMessageCard,
  dozoSkillDraftCard,
  isOwnCardBlock,
} from "../components/thread/dozo-message-cards";
import { MessageBubble } from "../components/thread/message-bubble";
import { rpc } from "./api/api";
import { DozoChatContext } from "./dozo-chat-target";
import { messagePresentationSegments, splitMessageBlocks } from "./messages/message-presentation";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(rpc).mockClear();
  platform.OS = "ios";
  surfaces.length = 0;
  onLongPress.mockClear();
  onAccessibilityAction.mockClear();
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

const onLongPress = vi.fn();
const onAccessibilityAction = vi.fn();
const actionProps = {
  accessibilityActions: [{ name: "reply", label: "Reply" }],
  onAccessibilityAction,
  onLongPress,
};
const body = "**Approved** [Notes](page:pg_private)\n\n```js\nanswer()\n```";
const [segment] = messagePresentationSegments([
  { kind: "progress", text: "private tool", activity: true },
  { kind: "text", text: body },
]);
const message = { id: "internal-id", role: "bot" as const, blocks: segment!.blocks };

function renderCard(props: Partial<ComponentProps<typeof MessageTextCard>> = {}) {
  act(() =>
    root.render(
      <MessageTextCard message={message} outgoing={false} actionProps={actionProps} {...props} />,
    ),
  );
  const captions = container.querySelectorAll("[data-caption]");
  return {
    text: captions[0]?.textContent,
    grouped: captions[0]?.closest("[data-group]"),
    copies: captions.length,
    groups: surfaces.filter((surface) => surface.accessible),
    labels: surfaces.flatMap((view) => view.accessibilityLabel ?? []),
  };
}

it.each([true, false])(
  "leaves reply text, links and code available to the native renderer (gestures %s)",
  (surfaceGestures) => {
    const { text, copies, grouped, groups, labels } = renderCard({ surfaceGestures });
    expect(copies).toBe(1);
    expect(text).toContain("Approved");
    expect(text).toContain("page:pg_private");
    expect(text).toContain("answer()");
    expect(text).not.toContain("private tool");
    expect(grouped).toBeNull();
    expect(labels).toEqual(["Message actions"]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.accessibilityActions).toEqual(actionProps.accessibilityActions);
    expect(groups[0]?.pointerEvents).toBe("box-none");
    expect(groups[0]?.children).toBeUndefined();
    const event = { nativeEvent: { actionName: "reply" } };
    groups[0]?.onAccessibilityAction?.(event);
    expect(onAccessibilityAction).toHaveBeenCalledExactlyOnceWith(event);
    if (surfaceGestures) expect(surfaces[0]?.onLongPress).toBeUndefined();
    else {
      surfaces[0]?.onLongPress?.();
      expect(onLongPress).toHaveBeenCalledOnce();
    }
  },
);

it("does not repeat a plain approval result in the message action label", () => {
  const { grouped, text, groups, labels } = renderCard({
    message: { ...message, blocks: [{ kind: "text", text: "Done." }] },
    actionProps: { ...actionProps, onLongPress: undefined },
  });
  expect(grouped).toBeNull();
  expect(text).toContain("Done.");
  expect(labels).toEqual(["Message actions"]);
  expect(groups).toHaveLength(1);
});

it("leaves quoted replies to the quote's existing actions and native caption", () => {
  const { grouped, groups, labels } = renderCard({
    quoteLines: <button type="button">Quote</button>,
  });
  expect(grouped).toBeNull();
  expect(groups).toHaveLength(0);
  expect(labels).toEqual([]);
});

it("has no empty focus target while streaming", () => {
  const { grouped, groups } = renderCard({
    message: { ...message, id: "progress:internal-id" },
    actionProps: {},
  });
  expect(grouped).toBeNull();
  expect(groups).toHaveLength(0);
});

it("retains the Android bubble and its actions", () => {
  platform.OS = "android";
  const { grouped, groups, labels } = renderCard();
  expect(grouped).toBeTruthy();
  expect(labels).toHaveLength(0);
  expect(groups[0]?.accessibilityActions).toEqual(actionProps.accessibilityActions);
});

it("keeps the user's own message grouped on iOS", () => {
  const { groups, labels, copies } = renderCard({
    message: { ...message, role: "user", blocks: [{ kind: "text", text: "Hello" }] },
    outgoing: true,
  });
  expect(copies).toBe(1);
  expect(groups).toHaveLength(1);
  expect(groups[0]?.children).toBeDefined();
  expect(groups[0]?.accessibilityActions).toEqual(actionProps.accessibilityActions);
  expect(labels).toEqual([]);
});

const runningHelper = {
  id: "card-1",
  role: "bot",
  botId: "bot-1",
  blocks: [
    { kind: "subagent", agentId: "card-1", name: "scout", task: "venues", status: "running" },
  ],
} as MobileMessage;

function show(
  chat: string | undefined,
  message = runningHelper,
  answer?: { onAnswer: (message: MobileMessage, answer: unknown) => Promise<void> },
) {
  act(() =>
    root.render(
      createElement(
        DozoChatContext.Provider,
        { value: chat },
        <MessageBubble
          botId="bot-1"
          bots={[]}
          showBotSenderName={false}
          canAnswer={Boolean(answer)}
          canDismiss={false}
          onAnswer={answer?.onAnswer ?? (async () => undefined)}
          onOpenBot={() => undefined}
          onOpenComputer={() => undefined}
          onPreviewFile={() => undefined}
          onPreviewImage={() => undefined}
          onOpenPeerChat={() => undefined}
          message={message}
          actionProps={{}}
        />,
      ),
    ),
  );
}
const stop = () =>
  [...container.querySelectorAll("button")].find((node) => node.textContent === "Stop");

// The helper's card is in one chat, and Stop names it: a stop that named the bot would look for the
// card in the bot's main chat.
it("stops a helper in an extra chat as that chat's", async () => {
  show("chat-1");
  await act(async () => stop()?.click());
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "threads/stopHelper",
    { chatBotId: "bot-1", chatId: "chat-1", messageId: "card-1" },
    expect.anything(),
  );
});

it("stops a helper in a bot's main chat as before", async () => {
  show(undefined);
  await act(async () => stop()?.click());
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "threads/stopHelper",
    { botId: "bot-1", messageId: "card-1" },
    expect.anything(),
  );
});

// A card with several questions, or one that takes several options (dozo/brand/brand.json,
// message-bubble.tsx), drawn by the same bubble; its tap logic is tested in @rakazo/core.
const choices = (...labels: string[]) =>
  labels.map((label, index) => ({ id: `choice-${index + 1}`, label }));
const questionsCard = (over: Record<string, unknown> = {}) =>
  ({
    id: "ask-1",
    role: "bot",
    botId: "bot-1",
    blocks: [
      {
        kind: "ask",
        text: "Which day?",
        detail: "For the weekly report",
        status: "pending",
        actions: choices("Mon", "Tue"),
        questions: [
          { text: "Which day?", actions: choices("Mon", "Tue") },
          { text: "Which parts?", actions: choices("Sales", "Costs", "Staff"), multiSelect: true },
        ],
        ...over,
      },
    ],
  }) as MobileMessage;
const option = (label: string) => container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const send = () =>
  [...container.querySelectorAll("button")].find((node) => node.textContent === "Send");
const tap = (label: string) => act(async () => option(label)?.click());

it("answers every question of a card with one Send", async () => {
  const onAnswer = vi.fn(async () => undefined);
  show(undefined, questionsCard(), { onAnswer });
  expect(container.textContent).toContain("For the weekly report");
  expect(option("Sales")?.getAttribute("role")).toBe("checkbox");
  expect(option("Mon")?.getAttribute("role")).toBe("radio");
  await tap("Mon");
  expect(send()?.disabled).toBe(true);
  for (const label of ["Tue", "Staff", "Sales", "Staff", "Costs"]) await tap(label);
  await act(async () => send()?.click());
  expect(onAnswer).toHaveBeenCalledWith(
    expect.objectContaining({ id: "ask-1" }),
    "Which day? → Tue\nWhich parts? → Sales, Costs",
  );
  expect(option("Staff")).toBeNull();
  expect(send()).toBeUndefined();
});

it("retires Send and disables the choices when answer permission is lost", async () => {
  const message = questionsCard({ detail: undefined });
  show(undefined, message, { onAnswer: vi.fn(async () => undefined) });
  await tap("Mon");
  await tap("Sales");
  expect(send()?.disabled).toBe(false);

  show(undefined, message);
  expect(send()).toBeUndefined();
  expect(option("Tue")?.getAttribute("aria-disabled")).toBe("true");
  expect(option("Costs")?.getAttribute("aria-disabled")).toBe("true");
});

it("keeps the card open when its answer did not go through", async () => {
  const onAnswer = vi.fn(async () => {
    throw new Error("offline");
  });
  show(undefined, questionsCard(), { onAnswer });
  await tap("Mon");
  await tap("Sales");
  await act(async () => send()?.click());
  expect(Alert.alert).toHaveBeenCalledWith("Could not submit answer", expect.any(String));
  expect(send()).toBeDefined();
});

it("shows what an answered card chose, and every option when the answer was typed", () => {
  show(
    undefined,
    questionsCard({ status: "answered", answer: "Which day? → Mon\nWhich parts? → Staff" }),
  );
  expect(option("Tue")).toBeNull();
  expect(option("Staff")).not.toBeNull();
  show(undefined, questionsCard({ status: "answered", answer: "Monday, everything" }));
  expect(option("Tue")).not.toBeNull();
  expect(send()).toBeUndefined();
});

const draft = { kind: "skill_draft", skillId: "skill-1" } as Parameters<
  typeof dozoSkillDraftCard
>[0];

// The handoff marker and the skill draft card have their own tests; this is which one is drawn.
it("draws a handoff as Dozo's marker in a one-to-one chat only, and a skill draft as its card", () => {
  const message = {
    ...runningHelper,
    blocks: [{ kind: "handoff", fromBotId: "bot-1", toBotId: "bot-2", text: "Book it" }],
  } as MobileMessage;
  const chat = {
    bots: [],
    canAnswer: true,
    onAnswer: async () => undefined,
    onOpenBot: () => undefined,
    actionProps: {},
  };
  expect(dozoMessageCard({ ...chat, message })?.props).toMatchObject({
    handoff: message.blocks[0],
    botId: "bot-1",
  });
  expect(dozoMessageCard({ ...chat, message, groupId: "group-1" })).toBeUndefined();
  expect(dozoSkillDraftCard(draft).key).toBe("skill-skill-1");
});

it("keeps a chart and skill draft separate from the text around them", () => {
  const text = { kind: "text", text: "Weekly sales" } as const;
  const chart = { kind: "chart" as const, name: "sales", spec: {}, data: [] };
  expect(splitMessageBlocks([text, text, chart, draft, text], isOwnCardBlock)).toEqual([
    [text, text],
    [chart],
    [draft],
    [text],
  ]);
});

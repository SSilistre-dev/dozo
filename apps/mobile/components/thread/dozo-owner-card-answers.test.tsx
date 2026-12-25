// @vitest-environment jsdom

import { dozoOfferedAnswers } from "@rakazo/core";
import type { ComponentProps, ReactNode } from "react";
import { act, createContext } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileMessage } from "../../lib/api/mobile-types";

// What an approval card on the phone offers the Space's owner on another member's run
// (dozo-offered-answers.ts, wired into message-bubble.tsx by dozo/brand/brand.json). Runs on the
// staged tree.

vi.mock("react-native", () => {
  const box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    ActivityIndicator: () => null,
    Alert: { alert: vi.fn() },
    I18nManager: { isRTL: false },
    Image: () => null,
    Linking: { openURL: vi.fn() },
    Platform: { OS: "ios", select: (options: { ios?: unknown }) => options.ios },
    Appearance: { getColorScheme: () => "light", addChangeListener: () => ({ remove() {} }) },
    Pressable: box,
    ScrollView: box,
    StyleSheet: { create: <T,>(styles: T) => styles },
    Text: box,
    TextInput: () => null,
    View: box,
    useWindowDimensions: () => ({ width: 393, height: 852, scale: 1, fontScale: 1 }),
  };
});
vi.mock("react-native-reanimated", () => ({
  default: { View: () => null },
  useAnimatedStyle: () => ({}),
  useReducedMotion: () => true,
  useSharedValue: (value: number) => ({ value }),
  withTiming: (value: number) => value,
}));
vi.mock("react-native-webview", () => ({ WebView: () => null }));
vi.mock("../../lib/notifications/live-notifications", () => ({ resumeLiveNotifications: vi.fn() }));
vi.mock("../../lib/api/network-cache", () => ({ clearNetworkCache: vi.fn() }));
vi.mock("../../lib/artifacts/artifact-open", () => ({}));
vi.mock("../../lib/native/native", () => ({
  native: {},
  useMobileTokens: () => ({}),
  useResolvedAppearance: () => "light",
}));
vi.mock("@rakazo/chat-ui/native", () => ({
  MarkdownLongPressContext: createContext(undefined),
  RemoteImagesContext: createContext(true),
  ChatMarkdown: () => null,
  withBlockMentions: <T,>(blocks: T) => blocks,
  useNativeLinkConfirm: () => vi.fn(),
  useLinkFavicon: () => ({ icon: null, unusable: () => undefined }),
  remoteImageRenders: () => false,
  markRemoteImageLoaded: () => undefined,
}));
vi.mock("../messages/message-caption", () => ({ MessageCaption: () => null }));
vi.mock("../bots/bot-avatar", () => ({ BotAvatar: () => null }));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: ({ label }: { label: string }) => <button type="button">{label}</button>,
}));
vi.mock("./ask-block", () => ({ AskBlock: () => null }));
vi.mock("./routine-event-row", () => ({ RoutineEventRows: () => null }));
vi.mock("../cards/AskTitle", () => ({ AskTitle: () => null }));
vi.mock("../cards/AppConnectCard", () => ({ AppConnectCard: () => null }));
vi.mock("../cards/PhoneCallCard", () => ({ PhoneCallCard: () => null }));
vi.mock("../cards/ChoiceCard", () => ({ ChoiceCard: () => null }));
vi.mock("../cards/ImportSetupCard", () => ({ ImportSetupCard: () => null }));
vi.mock("../cards/ComputerCard", () => ({ ComputerCard: () => null }));
vi.mock("../cards/change-undo", () => ({ ChangeUndo: () => null, isUndoableChange: () => false }));
vi.mock("../media/audio-attachment", () => ({ AudioAttachment: () => null }));
vi.mock("../media/inline-image-attachment", () => ({ InlineImageAttachment: () => null }));
vi.mock("../media/image-attachment-deck", () => ({ ImageAttachmentDeck: () => null }));
vi.mock("../integrations/plugin-icon", () => ({ PluginIcon: () => null }));
vi.mock("../../lib/pages/page-card", () => ({ PageCard: () => null }));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));

import { MessageBubble } from "./message-bubble";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const message = (effect: string) =>
  ({
    id: `message-${effect}`,
    threadId: "thread",
    runId: "run",
    role: "assistant",
    createdAt: "2026-12-25T00:00:00.000Z",
    blocks: [
      {
        kind: "ask",
        text: "Go ahead?",
        approvalEffectId: effect,
        status: "pending",
        actions: [
          { id: "allow", label: "Allow once" },
          { id: "always", label: "Always allow" },
          { id: "deny", label: "Deny" },
        ],
      },
    ],
  }) as unknown as MobileMessage;

/** The buttons the viewer gets, from the snapshot the server sends them. */
async function offered(effect: string, viewerId: "owner" | "member") {
  const snapshot = {
    messages: [message(effect)],
    activeRuns: [{ id: "run", userId: "member" }],
    // Only an owner's snapshot carries these (dozo-thread-snapshot.ts).
    ...(viewerId === "owner"
      ? { othersCardAnswers: ["allow", "deny"], othersDenyOnly: ["saved-card", "purchase"] }
      : {}),
  };
  const [shown] = dozoOfferedAnswers(snapshot, viewerId)!;
  const props = {
    message: shown,
    botId: "bot",
    bots: [],
    canAnswer: true,
    onAnswer: async () => undefined,
    actionProps: {},
  } as unknown as ComponentProps<typeof MessageBubble>;
  await act(async () => root.render(<MessageBubble {...props} />));
  return [...container.querySelectorAll("button")].map((button) => button.textContent);
}

describe("another member's approval card on the phone", () => {
  it.each(["saved-card", "purchase"])("offers the owner only Deny for a %s", async (effect) => {
    expect(await offered(effect, "owner")).toEqual(["Deny"]);
  });

  it("offers the owner Allow once and Deny for a sign-in", async () => {
    expect(await offered("sign-in", "owner")).toEqual(["Allow once", "Deny"]);
  });

  it.each(["saved-card", "purchase", "sign-in"])(
    "offers the member their own answers for a %s",
    async (effect) => {
      expect(await offered(effect, "member")).toEqual([
        "Allow once",
        "Always allow this tool",
        "Deny",
      ]);
    },
  );
});

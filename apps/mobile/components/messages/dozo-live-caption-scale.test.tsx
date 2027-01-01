// @vitest-environment ctrl-dom

import { lightTokens } from "@rakazo/ui-tokens";
import type { ComponentProps, ReactNode } from "react";
import { act, createElement, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OpenPageContext, UserMentionsContext } from "../../lib/messages/message-mentions";
import { ThreadMessageList } from "../thread/thread-message-list";
import { MessageCaption } from "./message-caption";

const device = vi.hoisted(() => ({ os: "ios", scale: 1, events: new EventTarget() }));
function subscribe(listener: () => void) {
  device.events.addEventListener("change", listener);
  return () => device.events.removeEventListener("change", listener);
}

function resize(scale: number) {
  act(() => {
    device.scale = scale;
    device.events.dispatchEvent(new Event("change"));
  });
}

vi.mock("react-native", () => {
  function View({ children }: { children?: ReactNode }) {
    return createElement("div", null, children);
  }
  return {
    View,
    ScrollView: View,
    Pressable: View,
    Text: ({
      children,
      accessibilityRole,
      onPress,
    }: {
      children?: ReactNode;
      accessibilityRole?: string;
      onPress?: () => void;
    }) => createElement("span", { role: accessibilityRole, onClick: onPress }, children),
    Animated: { View, createAnimatedComponent: (component: unknown) => component },
    StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
    Platform: {
      get OS() {
        return device.os;
      },
      Version: 27,
      select: (options: { ios?: unknown }) => options.ios,
    },
    I18nManager: { isRTL: false },
    useWindowDimensions: () => ({
      fontScale: useSyncExternalStore(subscribe, () => device.scale),
    }),
  };
});

vi.mock("../bots/bot-avatar", () => ({ BotAvatar: () => null }));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../thread/thread-list-controls", () => ({ JumpToLatestButton: () => null }));
vi.mock("../../lib/appearance/appearance", () => ({ mobileTokens: () => lightTokens }));
vi.mock("react-native-screens/experimental", () => ({
  ScrollViewMarker: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: ({ renderItem }: { renderItem: () => ReactNode }) => renderItem(),
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  device.os = "ios";
  device.scale = 1;
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

function mount(pinned = false) {
  const openPage = vi.fn();
  const onOpenBot = vi.fn();
  const props = { tokens: lightTokens, colorScheme: "light", streaming: false } as const;
  const user = "user";
  const bot = "bot";
  const row = vi.fn(() => (
    <article key="one">
      <OpenPageContext value={openPage}>
        <UserMentionsContext
          value={{ targets: [{ kind: "bot", id: "ada", name: "Ada", color: "blue" }], onOpenBot }}
        >
          <MessageCaption {...props} role={user} text="Read [Plan](page:pg_1) @Ada" />
        </UserMentionsContext>
      </OpenPageContext>
      <MessageCaption {...props} role={bot} text="Answer" />
    </article>
  ));
  const list = {
    scroll: {
      helperViewport: { current: null },
      list: { current: null },
      pinnedList: { current: null },
      state: { detached: false },
      showPinnedPage: pinned,
      pinnedNewerCursor: null,
    },
    headerClearance: { padding: 80, minHeight: 80 },
    columnPadding: { paddingStart: 12, paddingEnd: 12 },
    bottomInset: 0,
    threadKey: "chat",
    visibleMessages: [{ id: "one" }],
    renderMessageRow: row,
    renderItem: row,
  } as unknown as ComponentProps<typeof ThreadMessageList>;
  act(() => root.render(<ThreadMessageList {...list} />));
  return { row, openPage, onOpenBot };
}

function paragraph() {
  return container.querySelector("article > span");
}

it("refreshes only the mounted iOS user paragraph at each effective size, keeping links usable", () => {
  const { row, openPage, onOpenBot } = mount();
  const cell = container.querySelector("article");
  const answer = container.querySelector("rn-enriched-markdown");
  const large = paragraph();
  expect(large?.textContent).toContain("Plan");
  expect(answer?.textContent).toBe("Answer");

  resize(1.118);
  const extraLarge = paragraph();
  expect(extraLarge).not.toBe(large);
  resize(1.786);
  const capped = paragraph();
  expect(capped).not.toBe(extraLarge);
  resize(2.643);
  expect(paragraph()).toBe(capped);
  resize(0.941);
  const smaller = paragraph();
  expect(smaller).not.toBe(capped);
  resize(1);
  expect(paragraph()).not.toBe(smaller);
  expect(container.querySelector("article")).toBe(cell);
  expect(container.querySelector("rn-enriched-markdown")).toBe(answer);
  expect(row).toHaveBeenCalledTimes(1);

  const links = Array.from(container.querySelectorAll<HTMLElement>('[role="link"]'));
  expect(links).toHaveLength(2);
  act(() => {
    for (const link of links) link.click();
  });
  expect(openPage).toHaveBeenCalledExactlyOnceWith("pg_1");
  expect(onOpenBot).toHaveBeenCalledExactlyOnceWith("ada", "Ada");
});

it.each([
  ["ios", true],
  ["android", false],
] as const)("leaves %s pinned=%s text mounted", (os, pinned) => {
  device.os = os;
  mount(pinned);
  const current = paragraph();
  expect(current?.textContent).toContain("Plan");
  resize(1.786);
  expect(paragraph()).toBe(current);
});

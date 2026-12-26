// @vitest-environment jsdom
import type { ReactNode, RefObject } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ThreadComposerHandle } from "../components/composer/thread-composer";

// The queue above the phone's composer, the send button's way to it and Stop beside it
// (dozo/brand/brand.json, thread-screen.tsx and thread-composer.tsx).

type Save = {
  save: (
    input: unknown,
    send: (path: string, input: unknown) => Promise<unknown>,
  ) => Promise<unknown>;
  onFailed?: (error: Error, input: unknown) => unknown;
};
type AlertButton = { text: string; onPress?: () => void };
type MenuAction = { id: string; title: string; attributes: { disabled: boolean } };

const ui = vi.hoisted(() => ({
  os: "android",
  alert: vi.fn(),
  sheet: vi.fn(),
  send: vi.fn(async (_path: string, _input: unknown) => ({})),
  invalidate: vi.fn(),
  data: undefined as { messages: Array<{ id: string; text: string }> } | undefined,
  saves: [] as Save[],
  pending: false,
  signal: () => {},
  ask: vi.fn(),
  a11y: undefined as undefined | ((event: { nativeEvent: { actionName: string } }) => void),
}));

vi.mock("react-native", () => ({
  Alert: { alert: ui.alert },
  Platform: {
    get OS() {
      return ui.os;
    },
  },
  ScrollView: ({ children }: { children?: ReactNode }) => <ul>{children}</ul>,
  View: ({
    children,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
  }) => <li aria-label={accessibilityLabel}>{children}</li>,
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Pressable: (props: {
    accessibilityLabel: string;
    disabled?: boolean;
    onPress: () => void;
    onLongPress?: () => void;
    accessibilityActions?: unknown;
    onAccessibilityAction?: typeof ui.a11y;
  }) => {
    ui.a11y = props.onAccessibilityAction;
    return (
      <button
        type="button"
        aria-label={props.accessibilityLabel}
        disabled={props.disabled}
        data-actions={JSON.stringify(props.accessibilityActions)}
        onClick={props.onPress}
        onContextMenu={props.onLongPress}
      />
    );
  },
}));
vi.mock("@expo/ui/community/menu", () => ({
  MenuView: (props: {
    children?: ReactNode;
    actions: MenuAction[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => (
    <div>
      {props.children}
      {props.actions.map((action) => (
        <button
          key={action.id}
          type="button"
          disabled={action.attributes.disabled}
          onClick={() => props.onPressAction({ nativeEvent: { event: action.id } })}
        >
          {action.title}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("./native/native", () => ({
  useMobileTokens: () => ({}),
  useResolvedAppearance: () => "light",
}));
vi.mock("./native/ios-action-sheet", () => ({ showIOSActionSheet: ui.sheet }));
vi.mock("../components/native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../components/bots/profile-edit-dialog", () => ({
  useTextEditDialog: () => ({ ask: ui.ask, dialog: null }),
}));
vi.mock("./api/roster-signals", () => ({
  useSpaceChanges: (_topic: string, listener: () => void) => {
    ui.signal = listener;
  },
}));
vi.mock("./api/user-error", () => ({ errorText: (error: Error) => error.message }));
vi.mock("./query/screen-query", () => ({ useScreenQuery: () => ({ data: ui.data }) }));
vi.mock("./query/query", () => ({
  queryClient: { invalidateQueries: ui.invalidate },
  rpcQuery: (path: string, input: unknown) => ({ queryKey: [path, input] }),
  useSave: (options: Save) => {
    ui.saves.push(options);
    return {
      pending: ui.pending,
      run: (input: unknown) =>
        options.save(input, ui.send).catch((error: Error) => options.onFailed?.(error, input)),
    };
  },
}));

import { Pressable } from "react-native";
import { DozoStopButton, useDozoQueuePress } from "../components/thread/dozo-queue-actions";
import { DozoQueued } from "../components/thread/dozo-queued";

const sendNow = vi.fn();
function SendButton({ ready = true }: { ready?: boolean }) {
  return (
    <Pressable accessibilityLabel="Send" onPress={sendNow} {...useDozoQueuePress(ready, sendNow)} />
  );
}

let root: Root;
let container: HTMLDivElement;
const composer = { snapshot: vi.fn(), reset: vi.fn(), insert: vi.fn() };
const composerRef = { current: composer } as { current: typeof composer | null };

type Snap = { run: { id: string; status: string } | null } | null;
const render = (
  props: { botId?: string; running?: boolean; ready?: boolean; snap?: Snap; groupId?: string } = {},
) =>
  act(() =>
    root.render(
      <DozoQueued
        botId={"botId" in props ? props.botId : "bot-1"}
        running={props.running ?? true}
        composerRef={composerRef as unknown as RefObject<ThreadComposerHandle | null>}
        chat={props.groupId ? { groupId: props.groupId } : { botId: "bot-1" }}
        snap={props.snap ?? null}
      >
        <SendButton ready={props.ready} />
        <DozoStopButton pillStyle={{}} hitSlop={6} inset={0} />
      </DozoQueued>,
    ),
  );
const button = (name: string, at = 0) =>
  [...container.querySelectorAll("button")].filter((b) => b.textContent === name)[at]!;
const press = (element: Element) =>
  act(() => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const longPress = () =>
  act(() =>
    container
      .querySelector('[aria-label="Send"]')!
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })),
  );
const flush = () => act(async () => {});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  ui.os = "android";
  ui.saves = [];
  ui.pending = false;
  ui.data = {
    messages: [
      { id: "a", text: "First" },
      { id: "b", text: "Second" },
    ],
  };
  composer.snapshot.mockReturnValue({ promptText: "  Later  " });
  composerRef.current = composer;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("lists the queue in send order, each with only the moves it has room for", () => {
  render();
  expect(
    [...container.querySelectorAll("li")].map((row) => row.getAttribute("aria-label")),
  ).toEqual(["First", "Second"]);
  expect(button("Move up", 0)).toBeTruthy();
  expect([...container.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
    "Edit",
    "Send now",
    "Move down",
    "Remove",
    "Edit",
    "Send now",
    "Move up",
    "Remove",
    "",
  ]);
  ui.signal();
  expect(ui.invalidate).toHaveBeenCalledWith({
    queryKey: ["dozoQueue/queued", { botId: "bot-1" }],
  });
});

it("shows no list when nothing waits, and nothing at all outside a bot's one-to-one chat", () => {
  ui.data = undefined;
  render();
  expect(container.querySelector("ul")).toBeNull();
  render({ botId: undefined });
  expect(container.querySelector("ul")).toBeNull();
  longPress();
  expect(ui.alert).not.toHaveBeenCalled();
});

it("sends, moves and removes a queued message through the server", async () => {
  render();
  press(button("Send now", 1));
  press(button("Move down", 0));
  press(button("Move up", 0));
  press(button("Remove", 0));
  await flush();
  expect(ui.send.mock.calls).toEqual([
    ["dozoQueue/sendQueuedNow", { id: "b" }],
    ["dozoQueue/reorderQueued", { botId: "bot-1", ids: ["b", "a"] }],
    ["dozoQueue/reorderQueued", { botId: "bot-1", ids: ["b", "a"] }],
    ["dozoQueue/removeQueued", { id: "a" }],
  ]);
});

it("edits a message in the native dialog, and saves only a changed text", async () => {
  render();
  press(button("Edit", 0));
  const [text, commit] = ui.ask.mock.calls[0]!;
  expect(text).toBe("First");
  act(() => commit("First"));
  act(() => commit(""));
  act(() => commit("First, edited"));
  await flush();
  expect(ui.send.mock.calls).toEqual([
    ["dozoQueue/editQueued", { id: "a", text: "First, edited" }],
  ]);
});

it("disables the menu while a change is saving, and says why a change failed", async () => {
  ui.pending = true;
  render();
  expect(button("Remove", 0).disabled).toBe(true);
  ui.pending = false;
  render();
  ui.send.mockRejectedValueOnce(new Error("That message is no longer queued"));
  press(button("Remove", 0));
  await flush();
  expect(ui.alert).toHaveBeenCalledWith("That message is no longer queued");
});

it("offers Queue or Send now on a long press while a turn runs, and queues the trimmed text", async () => {
  render();
  longPress();
  const [title, , buttons] = ui.alert.mock.calls[0] as [string, undefined, AlertButton[]];
  expect(title).toBe("Queue");
  expect(buttons.map((b) => b.text)).toEqual(["Cancel", "Send now", "Queue"]);
  buttons[1]!.onPress!();
  expect(sendNow).toHaveBeenCalledTimes(1);
  act(() => buttons[2]!.onPress!());
  await flush();
  expect(composer.reset).toHaveBeenCalled();
  expect(ui.send).toHaveBeenCalledWith("dozoQueue/enqueue", { botId: "bot-1", text: "Later" });
});

it("uses the action sheet on iOS and gives assistive tech Queue as an action", () => {
  ui.os = "ios";
  render();
  const send = container.querySelector('[aria-label="Send"]')!;
  expect(JSON.parse(send.getAttribute("data-actions")!)).toEqual([
    { name: "queue", label: "Queue" },
  ]);
  longPress();
  const [options, choose] = ui.sheet.mock.calls[0]!;
  expect(options).toEqual({ options: ["Queue", "Send now", "Cancel"], cancelButtonIndex: 2 });
  choose(2);
  expect(sendNow).not.toHaveBeenCalled();
  choose(1);
  expect(sendNow).toHaveBeenCalledTimes(1);
  act(() => choose(0));
  act(() => ui.a11y!({ nativeEvent: { actionName: "activate" } }));
  act(() => ui.a11y!({ nativeEvent: { actionName: "queue" } }));
  expect(composer.reset).toHaveBeenCalledTimes(2);
});

it("offers nothing extra with no turn under way or a draft that is not text alone", () => {
  render({ running: false });
  longPress();
  render({ ready: false });
  longPress();
  expect(ui.alert).not.toHaveBeenCalled();
  expect(container.querySelector('[aria-label="Send"]')!.getAttribute("data-actions")).toBeNull();
});

it("queues nothing empty or while an add is saving, and puts a refused text back", async () => {
  render();
  composer.snapshot.mockReturnValue({ promptText: "   " });
  act(() => ui.a11y!({ nativeEvent: { actionName: "queue" } }));
  ui.pending = true;
  render();
  composer.snapshot.mockReturnValue({ promptText: "Later" });
  act(() => ui.a11y!({ nativeEvent: { actionName: "queue" } }));
  expect(composer.reset).not.toHaveBeenCalled();
  ui.pending = false;
  render();
  ui.send.mockRejectedValueOnce(new Error("Up to 20 messages can wait in a chat"));
  act(() => ui.a11y!({ nativeEvent: { actionName: "queue" } }));
  await flush();
  expect(composer.insert).toHaveBeenCalledWith("Later");
  expect(ui.alert).toHaveBeenCalledWith("Up to 20 messages can wait in a chat");
});

it("queues nothing with no composer, and alerts even when the composer has gone", async () => {
  render();
  ui.send.mockRejectedValueOnce(new Error("Up to 20 messages can wait in a chat"));
  act(() => ui.a11y!({ nativeEvent: { actionName: "queue" } }));
  composerRef.current = null;
  await flush();
  expect(ui.alert).toHaveBeenCalledWith("Up to 20 messages can wait in a chat");
  act(() => ui.a11y!({ nativeEvent: { actionName: "queue" } }));
  expect(ui.send).toHaveBeenCalledTimes(1);
});

const stop = () => container.querySelector<HTMLButtonElement>('[aria-label="Stop"]');
const running = (id = "r1"): Snap => ({ run: { id, status: "running" } });

it("offers Stop beside Send only while a reply runs, in a group too", () => {
  render();
  expect(stop()).toBeNull();
  render({ snap: running() });
  expect(stop()).not.toBeNull();
  expect(container.querySelector('[aria-label="Send"]')).not.toBeNull();
  render({ botId: undefined, groupId: "group-1", snap: running() });
  expect(stop()).not.toBeNull();
});

it("stops the reply in the chat on screen, and is disabled while it stops", async () => {
  render({ botId: undefined, groupId: "group-1", snap: running() });
  press(stop()!);
  await flush();
  expect(ui.send.mock.calls).toEqual([["threads/stop", { groupId: "group-1" }]]);
  expect(stop()!.disabled).toBe(true);
});

it("says why a stop failed and offers Stop again", async () => {
  ui.send.mockRejectedValueOnce(new Error("Only the Space owner can stop this reply"));
  render({ snap: running() });
  press(stop()!);
  await flush();
  expect(ui.alert).toHaveBeenCalledWith(
    "Failed to stop",
    "Only the Space owner can stop this reply",
  );
  expect(stop()!.disabled).toBe(false);
});

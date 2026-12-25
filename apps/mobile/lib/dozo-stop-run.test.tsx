// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The composer's Stop on the phone (dozo/brand/brand.json, thread-screen.tsx and
// thread-composer.tsx): offered while a reply runs in the chat on screen, as on the web.

type Save = {
  save: (input: unknown, send: typeof ui.send) => Promise<unknown>;
  onFailed?: (error: Error, input: unknown) => unknown;
};

const ui = vi.hoisted(() => ({
  alert: vi.fn(),
  send: vi.fn(async (_path: string, _input: unknown): Promise<unknown> => ({ ok: true })),
}));

vi.mock("react-native", () => ({
  Alert: { alert: ui.alert },
  View: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Pressable: (props: {
    accessibilityLabel: string;
    accessibilityState: { busy: boolean };
    disabled: boolean;
    onPress: () => void;
    children?: ReactNode;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      aria-busy={props.accessibilityState.busy}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("./native/native", () => ({ useMobileTokens: () => ({}) }));
vi.mock("../components/native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("./api/user-error", () => ({ errorText: (error: Error) => error.message }));
vi.mock("./query/query", () => ({
  useSave: (options: Save) => ({
    run: (input: unknown) =>
      options.save(input, ui.send).catch((error: Error) => options.onFailed?.(error, input)),
  }),
}));

import { DozoStopButton, DozoStopRun } from "../components/thread/dozo-stop-run";

type Run = { id: string; status: string };
type Chat = { botId?: string; groupId?: string; chatId?: string; sideThreadId?: string };

let root: Root;
let container: HTMLDivElement;

const render = (snap: { run: Run | null; activeRuns?: Run[] } | null, chat: Chat = {}) =>
  act(() =>
    root.render(
      <DozoStopRun botId="bot-1" {...chat} snap={snap}>
        <DozoStopButton pillStyle={{}} hitSlop={6} style={{}} />
      </DozoStopRun>,
    ),
  );
const stop = () => container.querySelector<HTMLButtonElement>('[aria-label="Stop"]');
const press = () =>
  act(async () => {
    stop()!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("offers Stop only while a reply is working or waiting on the user", () => {
  render(null);
  expect(stop()).toBeNull();
  render({ run: { id: "r1", status: "completed" } });
  expect(stop()).toBeNull();
  render({ run: { id: "r1", status: "running" } });
  expect(stop()).not.toBeNull();
  render({ run: null, activeRuns: [{ id: "r2", status: "waiting_input" }] });
  expect(stop()).not.toBeNull();
});

it.each([
  ["a bot's chat", {}, { botId: "bot-1" }],
  ["a side chat", { sideThreadId: "side-1" }, { botId: "bot-1", sideThreadId: "side-1" }],
  ["an extra chat", { chatId: "chat-1" }, { chatBotId: "bot-1", chatId: "chat-1" }],
  ["a group", { botId: undefined, groupId: "group-1" }, { groupId: "group-1" }],
])("stops the reply in %s, the chat on screen", async (_, chat, target) => {
  render({ run: { id: "r1", status: "running" } }, chat);
  await press();
  expect(ui.send.mock.calls).toEqual([["threads/stop", target]]);
});

it("stays disabled after a stop until those replies end, and a newer reply can be stopped", async () => {
  render({ run: { id: "r1", status: "running" } });
  await press();
  expect(stop()!.disabled).toBe(true);
  expect(stop()!.getAttribute("aria-busy")).toBe("true");
  await press();
  expect(ui.send).toHaveBeenCalledTimes(1);
  render({ run: { id: "r2", status: "queued" } });
  expect(stop()!.disabled).toBe(false);
  await press();
  expect(ui.send).toHaveBeenCalledTimes(2);
});

it("says why a stop failed and offers Stop again", async () => {
  ui.send.mockRejectedValueOnce(new Error("Only the Space owner can stop this reply"));
  render({ run: { id: "r1", status: "running" } });
  await press();
  expect(ui.alert).toHaveBeenCalledWith(
    "Failed to stop",
    "Only the Space owner can stop this reply",
  );
  expect(stop()!.disabled).toBe(false);
});

// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { GestureResponderEvent } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dragMotion } from "../../lib/dozo-chat-native.test-support";
import { useReplySwipe } from "./use-reply-swipe";

const device = vi.hoisted(() => ({
  reduceMotion: false,
  haptics: vi.fn(),
}));

vi.mock("../../lib/native/haptics", () => ({ hapticSelection: device.haptics }));
vi.mock("react-native-reanimated", () => ({ useReducedMotion: () => device.reduceMotion }));

function touch(pageX: number, count = 1) {
  return {
    nativeEvent: { pageX, pageY: 262, touches: Array(count) },
  } as unknown as GestureResponderEvent;
}

const reply = vi.fn();
let root: ReturnType<typeof createRoot>;
let row: ReturnType<typeof useReplySwipe>;
function Row({ enabled = true }) {
  row = useReplySwipe(enabled, reply);
  return null;
}

function drag() {
  act(() => {
    row.onSwipeStart?.(touch(183));
    row.handlers?.onTouchMove(touch(277));
  });
  expect(row.armed).toBe(true);
  expect(dragMotion.position).toBeGreaterThan(0);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  dragMotion.position = 0;
  dragMotion.destination = undefined;
  device.reduceMotion = false;
  root = createRoot(document.createElement("div"));
  act(() => root.render(<Row />));
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("replies once and keeps returning home through a composer update and a tap", () => {
  drag();
  act(() => row.handlers?.onTouchEnd(touch(277, 0)));
  act(() => root.render(<Row />));
  expect(dragMotion.destination).toBe(0);
  dragMotion.position = 10;
  act(() => {
    row.onSwipeStart?.(touch(190));
    row.handlers?.onTouchMove(touch(193));
    row.handlers?.onTouchEnd(touch(193, 0));
  });
  expect(dragMotion.position).toBe(10);
  expect(dragMotion.destination).toBe(0);
  expect(reply).toHaveBeenCalledOnce();
  expect(device.haptics).toHaveBeenCalledOnce();
  expect(row.armed).toBe(false);
});

it("lets a new drag interrupt the return and clears it immediately during selection", () => {
  drag();
  act(() => row.handlers?.onTouchCancel());
  expect(dragMotion.destination).toBe(0);
  drag();
  expect(dragMotion.destination).toBeUndefined();
  act(() => root.render(<Row enabled={false} />));
  expect(dragMotion.position).toBe(0);
  expect(row.armed).toBe(false);
  expect(reply).not.toHaveBeenCalled();
});

it("resets without animation when a second finger cancels a reduced-motion drag", () => {
  device.reduceMotion = true;
  act(() => root.render(<Row />));
  drag();
  act(() => {
    row.handlers?.onTouchMove(touch(277, 2));
    row.handlers?.onTouchEnd(touch(277, 0));
  });
  expect(dragMotion.position).toBe(0);
  expect(dragMotion.destination).toBeUndefined();
  expect(reply).not.toHaveBeenCalled();
});

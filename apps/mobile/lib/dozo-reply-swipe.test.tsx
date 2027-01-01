// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { GestureResponderEvent } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useReplySwipe } from "../components/thread/use-reply-swipe";

const device = vi.hoisted(() => ({
  position: 0,
  destination: undefined as number | undefined,
  reduceMotion: false,
  haptics: vi.fn(),
}));

vi.mock("./native/haptics", () => ({ hapticSelection: device.haptics }));
vi.mock("react-native-reanimated", () => ({ useReducedMotion: () => device.reduceMotion }));
vi.mock("react-native", () => {
  // A direct update interrupts any pending return on the native animation driver.
  const value = {
    setValue(position: number) {
      device.destination = undefined;
      device.position = position;
    },
  };
  return {
    Animated: {
      timing: (_value: unknown, { toValue }: { toValue: number }) => ({
        start: () => {
          device.destination = toValue;
        },
      }),
    },
    Dimensions: { get: () => ({ width: 375 }) },
    useAnimatedValue: () => value,
  };
});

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
  expect(device.position).toBeGreaterThan(0);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  device.position = 0;
  device.destination = undefined;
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
  expect(device.destination).toBe(0);
  device.position = 10;
  act(() => {
    row.onSwipeStart?.(touch(190));
    row.handlers?.onTouchMove(touch(193));
    row.handlers?.onTouchEnd(touch(193, 0));
  });
  expect(device.position).toBe(10);
  expect(device.destination).toBe(0);
  expect(reply).toHaveBeenCalledOnce();
  expect(device.haptics).toHaveBeenCalledOnce();
  expect(row.armed).toBe(false);
});

it("lets a new drag interrupt the return and clears it immediately during selection", () => {
  drag();
  act(() => row.handlers?.onTouchCancel());
  expect(device.destination).toBe(0);
  drag();
  expect(device.destination).toBeUndefined();
  act(() => root.render(<Row enabled={false} />));
  expect(device.position).toBe(0);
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
  expect(device.position).toBe(0);
  expect(device.destination).toBeUndefined();
  expect(reply).not.toHaveBeenCalled();
});

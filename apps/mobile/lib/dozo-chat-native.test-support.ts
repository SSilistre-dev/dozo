import type { ReactNode, Ref } from "react";
import { vi } from "vitest";

type Surface = {
  accessible?: boolean;
  accessibilityLabel?: string;
  accessibilityActions?: { name: string; label: string }[];
  onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
  onLongPress?: () => void;
  pointerEvents?: string;
  children?: ReactNode;
};

const { platform, surfaces, screen, dragMotion } = vi.hoisted(() => ({
  screen: { scale: 1, resize: new EventTarget() },
  dragMotion: { position: 0, destination: undefined as number | undefined },
  platform: { Version: 27, OS: "ios", select: (options: { ios?: unknown }) => options.ios },
  surfaces: [] as Surface[],
}));

vi.mock("react-native", async () => {
  const { createElement, useImperativeHandle, useSyncExternalStore } = await import("react");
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
  function subscribe(listener: () => void) {
    screen.resize.addEventListener("change", listener);
    return () => screen.resize.removeEventListener("change", listener);
  }
  // Direct movement interrupts a return in progress on the same native driver.
  const offset = {
    setValue(position: number) {
      dragMotion.destination = undefined;
      dragMotion.position = position;
    },
  };
  return {
    Animated: {
      View: element("div"),
      createAnimatedComponent: (component: unknown) => component,
      timing: (_value: unknown, { toValue }: { toValue: number }) => ({
        start: () => {
          dragMotion.destination = toValue;
        },
      }),
    },
    useAnimatedValue: () => offset,
    ScrollView: element("div"),
    Dimensions: { get: () => ({ width: 393, height: 852 }) },
    I18nManager: { isRTL: false },
    Alert: { alert: vi.fn() },
    Appearance: { getColorScheme: () => "light", addChangeListener: () => ({ remove() {} }) },
    Linking: { openURL: vi.fn().mockResolvedValue(undefined) },
    Platform: platform,
    Pressable: element("button"),
    StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
    Text: element("span"),
    TextInput: element("input"),
    View: element("div"),
    useWindowDimensions: () => ({
      width: 393,
      height: 852,
      scale: 1,
      fontScale: useSyncExternalStore(subscribe, () => screen.scale),
    }),
  };
});

export { dragMotion, platform, screen, surfaces };

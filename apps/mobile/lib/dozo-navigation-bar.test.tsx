// @vitest-environment jsdom
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// What the Android module was told, in order; null stands for a platform without the module.
const bars = vi.hoisted(() => ({
  module: null as null | { setNavigationBarLight: (light: boolean) => Promise<void> },
  calls: [] as boolean[],
}));
vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => bars.module }));

import { useDozoNavigationBar } from "./dozo-navigation-bar";

function Layout({ light }: { light: boolean }) {
  useDozoNavigationBar(light);
  return null;
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  bars.calls = [];
  bars.module = {
    setNavigationBarLight: async (light) => {
      bars.calls.push(light);
    },
  };
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("gives Android's navigation bar the app's own Light or Dark look, again when it changes", async () => {
  await act(async () => root.render(createElement(Layout, { light: false })));
  await act(async () => root.render(createElement(Layout, { light: false })));
  await act(async () => root.render(createElement(Layout, { light: true })));
  expect(bars.calls).toEqual([false, true]);
});

it("does nothing where the module is absent (iOS)", async () => {
  bars.module = null;
  await act(async () => root.render(createElement(Layout, { light: true })));
  expect(bars.calls).toEqual([]);
});

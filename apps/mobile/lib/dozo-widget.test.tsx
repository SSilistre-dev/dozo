// @vitest-environment jsdom

import { flush } from "@rakazo/core/test-async";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DozoWidgetSourceSpace } from "./dozo-widget-snapshot";

const state = vi.hoisted(() => ({
  platform: { OS: "ios" },
  native: null as null | { write: ReturnType<typeof vi.fn>; clear: ReturnType<typeof vi.fn> },
  active: true,
  activeListeners: new Set<() => void>(),
  sessionListeners: new Set<() => void>(),
  locale: "en",
}));

vi.mock("react-native", () => ({ Platform: state.platform }));
vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: (name: string) => (name === "DozoWidget" ? state.native : null),
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    i18n: { locale: state.locale },
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.flatMap((part, index) => [part, values[index] ?? ""]).join(""),
  }),
}));
vi.mock("./platform/app-foreground", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    state.activeListeners.add(listener);
    return () => state.activeListeners.delete(listener);
  };
  return { useAppActive: () => useSyncExternalStore(subscribe, () => state.active) };
});
vi.mock("./api/session", () => ({
  subscribeSessionGeneration: (listener: () => void) => {
    state.sessionListeners.add(listener);
    return () => state.sessionListeners.delete(listener);
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const space = (status: string, name = "Sora"): DozoWidgetSourceSpace[] => [
  {
    id: "space-1",
    bots: [
      {
        id: "bot-1",
        name,
        color: "#4f8fd8",
        status,
        preview: "Send email → someone",
        updatedAt: "2026-11-29T09:36:00.000Z",
      },
    ],
  },
];

let root: Root;
let useDozoWidgetSnapshot: typeof import("./dozo-widget").useDozoWidgetSnapshot;

function Probe(props: { spaces: DozoWidgetSourceSpace[]; ready: boolean; signedOut: boolean }) {
  useDozoWidgetSnapshot(props.spaces, { ready: props.ready, signedOut: props.signedOut });
  return null;
}

async function show(spaces: DozoWidgetSourceSpace[], ready = true, signedOut = false) {
  await act(async () => {
    root.render(<Probe spaces={spaces} ready={ready} signedOut={signedOut} />);
    await flush();
  });
}

const written = () =>
  (state.native?.write.mock.calls ?? []).map(([json]) => JSON.parse(json as string));

beforeEach(async () => {
  vi.resetModules();
  state.platform.OS = "ios";
  state.native = { write: vi.fn(async () => true), clear: vi.fn(async () => true) };
  state.active = true;
  state.activeListeners.clear();
  state.sessionListeners.clear();
  state.locale = "en";
  ({ useDozoWidgetSnapshot } = await import("./dozo-widget"));
  root = createRoot(document.createElement("div"));
});

afterEach(() => act(() => root.unmount()));

it("writes the snapshot once for the same content, and again when it changes", async () => {
  await show(space("waiting_input"));
  await show(space("waiting_input"));
  expect(written()).toHaveLength(1);
  expect(written()[0]).toMatchObject({
    version: 1,
    locale: "en",
    labels: { needsAnswer: "Needs an answer", working: "Working…" },
    waitingCount: 1,
    waiting: [{ botId: "bot-1", spaceId: "space-1", name: "Sora", line: "Send email → someone" }],
  });
  await show(space("running"));
  expect(written()).toHaveLength(2);
  expect(written()[1]).toMatchObject({ waitingCount: 0, workingCount: 1 });
});

it("writes nothing before the inbox is ready, and clears once when signed out", async () => {
  await show(space("running"), false, false);
  expect(state.native?.write).not.toHaveBeenCalled();
  expect(state.native?.clear).not.toHaveBeenCalled();
  await show([], false, true);
  await show([], false, true);
  expect(state.native?.clear).toHaveBeenCalledOnce();
});

it("clears when the session changes, then writes the next account's bots even if they look the same", async () => {
  await show(space("running"));
  await act(async () => {
    for (const listener of state.sessionListeners) listener();
    await flush();
  });
  expect(state.native?.clear).toHaveBeenCalledOnce();
  await act(() => root.unmount());
  root = createRoot(document.createElement("div"));
  await show(space("running"));
  expect(written()).toHaveLength(2);
});

it("rewrites the same content when the app comes back to the front, so the widget knows it is fresh", async () => {
  await show(space("running"));
  const set = async (active: boolean) =>
    act(async () => {
      state.active = active;
      for (const listener of state.activeListeners) listener();
      await flush();
    });
  await set(false);
  expect(written()).toHaveLength(1);
  await set(true);
  expect(written()).toHaveLength(2);
  expect(written()[1].waiting).toEqual(written()[0].waiting);
});

it("does nothing where the native module is missing (Android, an older build)", async () => {
  state.platform.OS = "android";
  vi.resetModules();
  ({ useDozoWidgetSnapshot } = await import("./dozo-widget"));
  await show(space("running"));
  await show([], false, true);
  expect(state.native?.write).not.toHaveBeenCalled();
  expect(state.native?.clear).not.toHaveBeenCalled();
});

it("a failed or refused write is not thrown, and the same content is tried again next time", async () => {
  state.native?.write.mockRejectedValueOnce(new Error("no app group"));
  await show(space("running"));
  await show(space("running"));
  expect(written()).toHaveLength(2);
  // The module answers false when the App Group has no container.
  state.native?.write.mockResolvedValueOnce(false);
  await show(space("waiting_input"));
  await show(space("waiting_input"));
  expect(written()).toHaveLength(4);
  await show(space("waiting_input"));
  expect(written()).toHaveLength(4);
});

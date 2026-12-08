// @vitest-environment jsdom
import { flush } from "@rakazo/core/test-async";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ThreadComposerHandle } from "../components/composer/thread-composer";

const api = vi.hoisted(() => ({ rpc: vi.fn(), alert: vi.fn() }));

vi.mock("react-native", () => ({ Alert: { alert: api.alert }, Platform: { OS: "android" } }));
vi.mock("./api/api-server", () => ({}));
vi.mock("./auth/api-auth", () => ({}));
vi.mock("./api/api-live", () => ({}));
vi.mock("./api/api", () => ({
  currentApiBase: () => "https://app.example.test",
  selectedSpaceId: () => "space",
  captureApiRequestContext: async () => ({
    apiBase: "https://app.example.test",
    sessionGeneration: 1,
    headers: { "x-rakazo-space-id": "space" },
  }),
  rpc: api.rpc,
}));
vi.mock("./api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("./api/roster-signals", () => ({ useSpaceChanges: () => undefined }));
vi.mock("./query/screen-query", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  const { queryClient } = await import("./query/query");
  return {
    useScreenQuery: (read: Parameters<typeof useQuery>[0]) => useQuery(read, queryClient),
  };
});

import { moveQueued, queuedActions, useDozoQueued } from "./dozo-queued";
import { queryClient } from "./query/query";

it("offers a move only where there is a place to move to", () => {
  expect(queuedActions(0, 1)).toEqual(["edit", "send", "remove"]);
  expect(queuedActions(0, 3)).toEqual(["edit", "send", "down", "remove"]);
  expect(queuedActions(1, 3)).toEqual(["edit", "send", "up", "down", "remove"]);
  expect(queuedActions(2, 3)).toEqual(["edit", "send", "up", "remove"]);
});

it("moves one message a place and names every message in the new order", () => {
  expect(moveQueued(["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b"]);
  expect(moveQueued(["a", "b", "c"], "a", 1)).toEqual(["b", "a", "c"]);
  expect(moveQueued(["a", "b"], "a", -1)).toBeNull();
  expect(moveQueued(["a", "b"], "b", 1)).toBeNull();
  expect(moveQueued(["a"], "gone", 1)).toBeNull();
});

let root: Root;
let queued: ReturnType<typeof useDozoQueued>;
const composer = {
  snapshot: vi.fn(),
  reset: vi.fn(),
  insert: vi.fn(),
  addReply: vi.fn(),
};
function Probe() {
  queued = useDozoQueued("bot-1", { current: composer as ThreadComposerHandle });
  return null;
}
const enqueued = () => api.rpc.mock.calls.filter(([path]) => path === "dozoQueue/enqueue");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient.clear();
  api.alert.mockReset();
  api.rpc.mockReset().mockResolvedValue({ messages: [] });
  for (const fn of Object.values(composer)) fn.mockReset();
  composer.snapshot.mockReturnValue({ promptText: "  then the tests  " });
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
});

it("queues the composer's text and empties the composer", async () => {
  await act(async () => root.render(<Probe />));
  await act(() => flush());
  api.rpc.mockImplementation(async (path: string) =>
    path === "dozoQueue/enqueue" ? { id: "q-1" } : { messages: [] },
  );
  await act(async () => queued.queue());
  await vi.waitFor(() => expect(enqueued()).toHaveLength(1));
  expect(enqueued()[0]?.[1]).toEqual({ botId: "bot-1", text: "then the tests" });
  expect(composer.reset).toHaveBeenCalledTimes(1);
  expect(composer.insert).not.toHaveBeenCalled();
});

it("puts a refused message back in the composer and says why", async () => {
  await act(async () => root.render(<Probe />));
  await act(() => flush());
  api.rpc.mockImplementation(async (path: string) => {
    if (path === "dozoQueue/enqueue") throw new Error("full");
    return { messages: [] };
  });
  await act(async () => queued.queue());
  await vi.waitFor(() => expect(api.alert).toHaveBeenCalledTimes(1));
  expect(composer.insert).toHaveBeenCalledWith("then the tests");
});

it("queues nothing from an empty composer", async () => {
  composer.snapshot.mockReturnValue({ promptText: "   " });
  await act(async () => root.render(<Probe />));
  await act(async () => queued.queue());
  await act(() => flush());
  expect(enqueued()).toHaveLength(0);
  expect(composer.reset).not.toHaveBeenCalled();
});

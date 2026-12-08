// @vitest-environment jsdom

import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  rpc: vi.fn(),
  alert: vi.fn(),
  signal: { current: (() => {}) as () => unknown },
}));

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
  }),
}));
vi.mock("react-native", () => ({ Alert: { alert: api.alert } }));
vi.mock("./api/roster-signals", () => ({
  useRosterSignals: (read: () => unknown) => {
    api.signal.current = read;
  },
}));
vi.mock("./api/user-error", () => ({
  errorText: (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback,
}));
vi.mock("./query/query", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    queryClient,
    rpcQuery: (proc: string, input: unknown) => ({
      queryKey: [proc, input],
      queryFn: () => api.rpc(proc, input),
    }),
    // The app's save machinery, reduced to what this hook relies on: send, then report.
    useSave: <I,>(options: {
      save: (input: I, send: (proc: string, body: unknown) => Promise<unknown>) => Promise<unknown>;
      onFailed?: (error: Error, input: I) => unknown;
    }) => ({
      pending: false,
      run: (input: I) =>
        options
          .save(input, (proc, body) => api.rpc(proc, body) as Promise<never>)
          .catch((error: Error) => options.onFailed?.(error, input)),
    }),
  };
});

import { useDozoChatContext } from "./dozo-chat-context";
import { queryClient } from "./query/query";

let root: Root;
let hook: ReturnType<typeof useDozoChatContext>;
function Probe({ botId, chatId }: { botId: string; chatId?: string }) {
  hook = useDozoChatContext(botId, chatId);
  return null;
}
async function render(botId: string, chatId?: string) {
  await act(async () => root.render(createElement(Probe, { botId, chatId })));
  await act(async () => {});
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.rpc.mockReset();
  api.alert.mockReset();
  queryClient.clear();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("reads the open chat's context, again on the roster signal, and compacts that chat", async () => {
  api.rpc.mockResolvedValue({ percent: 40, compactable: true });
  await render("bot-1", "chat-1");
  expect(api.rpc).toHaveBeenCalledWith("dozoChatContext/get", { botId: "bot-1", chatId: "chat-1" });
  expect(hook.context).toEqual({ percent: 40, compactable: true });
  api.rpc.mockResolvedValue({ percent: null, compactable: false });
  await act(async () => {
    await api.signal.current();
  });
  expect(hook.context).toEqual({ percent: null, compactable: false });
  await act(async () => {
    await hook.compact.run(undefined);
  });
  expect(api.rpc).toHaveBeenLastCalledWith("dozoChatContext/compact", {
    botId: "bot-1",
    chatId: "chat-1",
  });
});

it("names the main chat by its bot, and says so when compacting fails", async () => {
  api.rpc.mockResolvedValue({ percent: 10, compactable: true });
  await render("bot-1");
  expect(api.rpc).toHaveBeenCalledWith("dozoChatContext/get", { botId: "bot-1" });
  api.rpc.mockRejectedValue(new Error("refused"));
  await act(async () => {
    await hook.compact.run(undefined);
  });
  expect(api.rpc).toHaveBeenLastCalledWith("dozoChatContext/compact", { botId: "bot-1" });
  expect(api.alert).toHaveBeenCalledWith("Could not compact the context", "refused");
});

// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), compact: vi.fn(), toastError: vi.fn() }));

vi.mock("../../lib/query/rpc", () => {
  const rpc = { dozoChatContext: { compact: api.compact } };
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});
vi.mock("../../lib/query/query", async (importOriginal) => ({
  ...(await importOriginal<typeof Query>()),
  useSpaceQueries: () => ({
    dozoChatContext: {
      get: {
        key: () => ["context"],
        queryOptions: ({ input }: { input: unknown }) => ({
          queryKey: ["context", input],
          queryFn: () => api.get(input),
        }),
      },
    },
  }),
}));
vi.mock("../../lib/dozo-error-text", () => ({ toastError: api.toastError }));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
  }),
}));
vi.mock("@rakazo/ui-web", () => ({
  DropdownMenuItem: ({ children, ...props }: ComponentProps<"button">) => (
    <button type="button" role="menuitem" {...props}>
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => <hr />,
  Progress: ({ value }: { value: number }) => <progress value={value} max={100} />,
}));

import type * as Query from "../../lib/query/query";
import { DozoChatContextItems } from "./dozo-chat-context";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render(props: { botId: string; chatId?: string }) {
  await act(async () => {
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <DozoChatContextItems {...props} />
      </QueryClientProvider>,
    );
  });
  await act(async () => {});
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.get.mockReset();
  api.compact.mockReset();
  api.toastError.mockReset();
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("shows the figure and Compact context for the open chat, and compacts it", async () => {
  api.get.mockResolvedValue({ percent: 42, compactable: true });
  api.compact.mockResolvedValue({ ok: true });
  await render({ botId: "bot-1", chatId: "chat-1" });
  expect(api.get).toHaveBeenCalledWith({ botId: "bot-1", chatId: "chat-1" });
  expect(container.textContent).toContain("42%");
  expect(container.querySelector("progress")?.getAttribute("value")).toBe("42");
  await act(async () => container.querySelector<HTMLElement>("[role=menuitem]")!.click());
  expect(api.compact).toHaveBeenCalledWith({ botId: "bot-1", chatId: "chat-1" });
});

it("shows only what the server backs, and nothing when it backs neither", async () => {
  api.get.mockResolvedValue({ percent: null, compactable: true });
  await render({ botId: "bot-1" });
  expect(api.get).toHaveBeenCalledWith({ botId: "bot-1" });
  expect(container.querySelector("progress")).toBeNull();
  expect(container.textContent).toContain("Compact context");
  api.get.mockResolvedValue({ percent: 30, compactable: false });
  await render({ botId: "bot-2" });
  expect(container.querySelector("[role=menuitem]")).toBeNull();
  api.get.mockResolvedValue({ percent: null, compactable: false });
  await render({ botId: "bot-3" });
  expect(container.innerHTML).toBe("");
});

it("says so when compacting fails", async () => {
  api.get.mockResolvedValue({ percent: 90, compactable: true });
  api.compact.mockRejectedValue(new Error("refused"));
  await render({ botId: "bot-1" });
  await act(async () => container.querySelector<HTMLElement>("[role=menuitem]")!.click());
  expect(api.toastError).toHaveBeenCalledWith(
    "Could not compact the context. Try again.",
    expect.any(Error),
  );
});

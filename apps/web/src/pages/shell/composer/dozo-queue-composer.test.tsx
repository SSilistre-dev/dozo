// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  enqueue: vi.fn(),
  send: vi.fn(),
  toastError: vi.fn(),
  sendDisabled: false,
  picked: false,
}));

vi.mock("../../../lib/query/rpc", () => {
  const rpc = { dozoQueue: { enqueue: api.enqueue } };
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});
vi.mock("../../../lib/query/query", async (importOriginal) => ({
  ...(await importOriginal<typeof Query>()),
  useSpaceQueries: () => ({
    dozoQueue: { queued: { key: () => ["dozoQueue", "queued"] } },
  }),
}));
vi.mock("../../../lib/dozo-error-text", () => ({
  errorText: () => "failed",
  toastError: api.toastError,
}));
vi.mock("@rakazo/ui-web", () => ({
  Button: ({
    variant: _v,
    size: _s,
    ...props
  }: ComponentProps<"button"> & Record<string, unknown>) => <button type="button" {...props} />,
}));
vi.mock("../../../components/IconTooltip", () => ({
  IconTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./dozo-queued-list", () => ({
  DozoQueuedList: ({ botId }: { botId: string }) => <div data-queued={botId} />,
}));
// Upstream's actions: whatever sits in the model picker's place, then Send.
vi.mock("./composer-parts", () => ({
  ComposerActions: ({ modelPicker, onSend }: { modelPicker?: ReactNode; onSend: () => void }) => (
    <div>
      {modelPicker}
      <button type="button" data-send onClick={onSend} />
    </div>
  ),
}));
// Upstream's composer, reduced to what the queue touches: its actions, and a send that hands the
// draft to `onSend` synchronously, as the real one does before its first await.
vi.mock("./composer", async () => {
  const { ComposerActions } = await import("./dozo-queue-send");
  return {
    Composer: (props: ComposerProps) => (
      <ComposerActions
        {...({ talk: {} } as ComponentProps<typeof ComposerActions>)}
        running={props.running}
        sendDisabled={api.sendDisabled}
        dozoPicked={api.picked}
        onSend={() => {
          void props.onSend("hello", [], "nonce-1").then(api.send);
        }}
      />
    ),
  };
});

import type * as Query from "../../../lib/query/query";
import type { Composer as Upstream } from "./composer";
import { Composer, queueBotId } from "./dozo-queue-composer";

type ComposerProps = ComponentProps<typeof Upstream> & {
  dozoSideChat?: boolean;
  dozoSending?: boolean;
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const ownSend = vi.fn();

async function render(over: Partial<ComposerProps> = {}) {
  const props = {
    draftKey: "bot:bot-1:thread-1",
    running: true,
    pendingAttachments: [],
    replyTarget: null,
    onSend: ownSend,
    ...over,
  } as unknown as ComposerProps;
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Composer {...props} />
      </QueryClientProvider>,
    );
  });
}
const queueButton = () => container.querySelector<HTMLButtonElement>('[aria-label="Queue"]');
const click = async (button: HTMLButtonElement | null) => {
  await act(async () => button?.click());
};

beforeEach(() => {
  vi.clearAllMocks();
  api.sendDisabled = false;
  api.picked = false;
  ownSend.mockResolvedValue(true);
  api.enqueue.mockResolvedValue({ id: "q-1" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("names the bot of a main chat only", () => {
  expect(queueBotId("bot:bot-1")).toBe("bot-1");
  expect(queueBotId("bot:bot-1:thread-1")).toBe("bot-1");
  expect(queueBotId("bot:bot-1:chat:chat-2")).toBeNull();
  expect(queueBotId("bot:bot-1:chat:chat-2:chat-2")).toBeNull();
  expect(queueBotId("group:group-1")).toBeNull();
});

it("queues the draft instead of sending it, and the composer clears it", async () => {
  await render();
  expect(container.querySelector('[data-queued="bot-1"]')).not.toBeNull();
  await click(queueButton());
  expect(api.enqueue).toHaveBeenCalledWith({ botId: "bot-1", text: "hello" });
  expect(ownSend).not.toHaveBeenCalled();
  expect(api.send).toHaveBeenCalledWith(true);
});

it("offers no queue for a draft with a teammate, routine or skill picked in it", async () => {
  api.picked = true;
  await render();
  expect(queueButton()).toBeNull();
  await click(container.querySelector("[data-send]"));
  expect(ownSend).toHaveBeenCalled();
});

it("keeps Send going into the running turn, also after a queue", async () => {
  await render();
  await click(queueButton());
  await click(container.querySelector("[data-send]"));
  expect(ownSend).toHaveBeenCalledWith("hello", [], "nonce-1");
  expect(api.enqueue).toHaveBeenCalledTimes(1);
});

it("gives the draft back with the reason when queueing fails", async () => {
  api.enqueue.mockRejectedValue(new Error("full"));
  await render();
  await click(queueButton());
  expect(api.toastError).toHaveBeenCalledWith("failed");
  expect(api.send).toHaveBeenCalledWith(false);
});

it.each([
  ["no turn runs", { running: false }],
  ["the draft carries files", { pendingAttachments: [{}] }],
  ["the draft replies to a message", { replyTarget: { id: "m-1" } }],
  ["a group", { draftKey: "group:group-1" }],
  ["an extra chat", { draftKey: "bot:bot-1:chat:chat-2:chat-2" }],
  ["a side chat", { draftKey: "bot:bot-1:thread-2", dozoSideChat: true }],
  // A queued message could reach the server before the send still on its way.
  ["a send of this chat is still on its way", { dozoSending: true }],
] as const)("offers no queue when %s", async (_case, over) => {
  await render(over as Partial<ComposerProps>);
  expect(queueButton()).toBeNull();
  await click(container.querySelector("[data-send]"));
  expect(ownSend).toHaveBeenCalled();
});

it("offers no queue while the draft cannot go", async () => {
  api.sendDisabled = true;
  await render();
  expect(queueButton()).toBeNull();
});

it("lists nothing queued outside a bot's main chat", async () => {
  await render({ draftKey: "group:group-1" });
  expect(container.querySelector("[data-queued]")).toBeNull();
});

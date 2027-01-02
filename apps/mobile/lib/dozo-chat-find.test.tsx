// @vitest-environment ctrl-dom
import type { SearchHit } from "@rakazo/contracts";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rpc } from "./api/api";
import { useThreadFind } from "./thread/thread-find";

// Runs on the branded tree: Find in chat in one of a bot's extra chats.
vi.mock("./api/api", () => ({ rpc: vi.fn() }));

const message = (messageId: string, chatId?: string): SearchHit => ({
  kind: "message",
  botId: "bot-1",
  ...(chatId ? { chatId } : {}),
  title: "Atlas",
  snippet: "match",
  messageId,
});

let root: Root;
let find: ReturnType<typeof useThreadFind>;
const jump = vi.fn(async (_messageId: string) => undefined);

function Probe({ chatId }: { chatId?: string }) {
  find = useThreadFind({ botId: "bot-1", chatId }, jump);
  return null;
}

const open = async (chatId?: string) => {
  await act(async () => root.render(createElement(Probe, { chatId })));
  await act(async () => vi.advanceTimersByTime(200));
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  jump.mockClear();
  // A server from before extra chats in search drops the id and answers with every chat of the bot.
  vi.mocked(rpc).mockReset();
  vi.mocked(rpc).mockResolvedValue({
    hits: [message("m-main"), message("m-extra", "chat-1"), message("m-other", "chat-2")],
  } as never);
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("asks for the open extra chat and steps through its matches only", async () => {
  await open("chat-1");
  await act(async () => find.setQuery("match"));
  await act(async () => vi.advanceTimersByTime(200));
  expect(vi.mocked(rpc).mock.calls.map(([, input]) => input)).toEqual([
    { q: "match", kind: "message", botId: "bot-1", chatId: "chat-1" },
  ]);
  expect(find.position).toBe("1/1");
  expect(jump.mock.calls).toEqual([["m-extra"]]);

  // The bot's main chat is another search, and holds none of its extra chats' messages.
  await open();
  expect(vi.mocked(rpc).mock.calls.at(-1)?.[1]).toEqual({
    q: "match",
    kind: "message",
    botId: "bot-1",
  });
  expect(jump.mock.calls.at(-1)).toEqual(["m-main"]);
  expect(find.position).toBe("1/1");
});

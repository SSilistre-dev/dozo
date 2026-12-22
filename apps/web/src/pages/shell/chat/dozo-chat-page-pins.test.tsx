// @vitest-environment jsdom

import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ pins: vi.fn(), chatPins: vi.fn() }));
vi.mock("../../../lib/query/rpc", () => {
  const rpc = { threads: { pins: api.pins }, pages: { chatPins: api.chatPins } };
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});

import { setDozoOpenChat } from "../../../lib/dozo-open-chat";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { dozoChatInput } from "../dozo-bot-chats-data";
import { MessagePinsProvider } from "./message-pins";

// Runs on the branded tree: a rule keeps an extra chat from asking for its bot's pinned pages.

let root: ReturnType<typeof createQueryRoot>;

/** The header's pins, asked for the chat on screen as the shell does. */
async function open() {
  await act(async () => {
    root.render(
      <MessagePinsProvider target={dozoChatInput({ botId: "bot-1" })}>x</MessagePinsProvider>,
    );
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.pins.mockReset().mockResolvedValue([]);
  api.chatPins.mockReset().mockResolvedValue([]);
  root = createQueryRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  setDozoOpenChat(null);
  vi.unstubAllGlobals();
});

it("asks for the pinned pages in a bot's main chat", async () => {
  await open();
  expect(api.chatPins.mock.calls.map(([input]) => input)).toEqual([{ botId: "bot-1" }]);
});

it("asks an extra chat for its own pinned messages only, as the pages belong to the main chat", async () => {
  setDozoOpenChat({ botId: "bot-1", chatId: "chat-1" });
  await open();
  expect(api.pins.mock.calls.map(([input]) => input)).toEqual([
    { chatBotId: "bot-1", chatId: "chat-1" },
  ]);
  expect(api.chatPins).not.toHaveBeenCalled();
});

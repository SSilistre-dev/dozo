import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  chats: undefined as { id: string }[] | undefined,
  read: vi.fn(),
}));
vi.mock("./query/query", () => ({
  rpcQuery: (method: string, input: object) => ({ queryKey: [method, input] }),
}));
vi.mock("./query/screen-query", () => ({
  useScreenQuery: (read: { queryKey: unknown }, options: { enabled: boolean }) => {
    api.read(read.queryKey, options.enabled);
    return { data: api.chats && { chats: api.chats } };
  },
}));

import { useDozoMeetingMode } from "./dozo-meeting-mode";

const bot = { id: "bot-1", threadId: "main" };
function mode(threadId?: string) {
  let seen: ReturnType<typeof useDozoMeetingMode> | undefined;
  function Probe() {
    seen = useDozoMeetingMode(bot, threadId);
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return seen;
}

beforeEach(() => {
  api.read.mockClear();
  api.chats = [{ id: "chat-1" }];
});

it("lets a recording from an extra chat be sent there, as to a shared chat", () => {
  expect(mode("chat-1")).toEqual({ conversationMode: "shared" });
  expect(api.read).toHaveBeenCalledWith(["dozoChats/list", { botId: "bot-1" }], true);
});

it("changes nothing for the main chat, an unknown thread, or before the list is read", () => {
  expect(mode("main")).toEqual({});
  expect(mode()).toEqual({});
  expect(api.read.mock.calls.map(([, enabled]) => enabled)).toEqual([false, false]);
  expect(mode("gone")).toEqual({});
  api.chats = undefined;
  expect(mode("chat-1")).toEqual({});
});

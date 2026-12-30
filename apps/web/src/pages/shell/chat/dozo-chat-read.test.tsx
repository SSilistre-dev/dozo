// @vitest-environment jsdom

import type { Bot } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isOptimisticallyRead, resetOptimisticUnread } from "../../../lib/chat/optimistic-unread";
import { setDozoOpenChat } from "../../../lib/dozo-open-chat";
import { useChatRead } from "./use-chat-read";

const bot = { id: "bot", threadId: "main", unread: true, snoozedUntil: "2020-01-01" } as Bot;
const target = { chatBotId: bot.id, chatId: "extra" };
const markRead = vi.fn();
const markUnread = vi.fn();
const setBots = vi.fn();
const rpc = { threads: { markRead, markUnread } } as unknown as Parameters<
  typeof useChatRead
>[0]["rpc"];
let root: ReturnType<typeof createRoot>;
let read: ReturnType<typeof useChatRead>;

function Chat({ threadId }: { threadId: string }) {
  read = useChatRead({
    rpc,
    snapshot: {
      threadId,
      messages: [
        { id: "m", threadId, seq: 7, role: "bot", blocks: [], createdAt: "2026-01-01T00:00:00Z" },
      ],
    },
    active: bot,
    groupId: undefined,
    activeGroup: undefined,
    snoozeNow: Date.parse("2026-01-01"),
    setBots,
    setGroups: vi.fn(),
  });
  return null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  setDozoOpenChat({ botId: bot.id, chatId: target.chatId });
  root = createRoot(document.createElement("div"));
  markRead.mockResolvedValue({ unreadAfterSeq: 3, unread: false });
  markUnread.mockResolvedValue({});
});

afterEach(() => {
  act(() => root.unmount());
  setDozoOpenChat(null);
  resetOptimisticUnread();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("never clears or wakes the main chat while opening and reading an extra chat", async () => {
  const pending = deferred<{ unreadAfterSeq: number; unread: boolean }>();
  markRead.mockReturnValueOnce(pending.promise);
  await act(async () => root.render(<Chat threadId="main" />));
  expect(markRead).not.toHaveBeenCalled();
  await act(async () => root.render(<Chat threadId="extra" />));
  expect(markRead).toHaveBeenCalledExactlyOnceWith({ ...target, displayedSeq: 7 });
  expect(isOptimisticallyRead("bot:bot")).toBe(false);
  expect(setBots).not.toHaveBeenCalled();
  await act(async () => pending.resolve({ unreadAfterSeq: 3, unread: false }));
  expect(read.unreadAfterSeq).toBe(3);
  expect(setBots).not.toHaveBeenCalled();
});

it("keeps a message unread in the extra chat even after reading the bot's own sidebar row", async () => {
  await act(async () => root.render(<Chat threadId="extra" />));
  await act(async () => read.markBotUnread(bot.id, "m"));
  expect(markUnread).toHaveBeenCalledExactlyOnceWith({ ...target, messageId: "m" });
  expect(setBots).not.toHaveBeenCalled();
  await act(async () => read.markBotRead(bot.id));
  expect(markRead).toHaveBeenLastCalledWith({ botId: bot.id });
  expect(read.markedUnreadMessageId).toBe("m");
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(markRead).toHaveBeenCalledTimes(2);
});

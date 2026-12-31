import type { Actor } from "@rakazo/contracts";
import { IsolationError } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import {
  DozoExtraChatUnsupportedError,
  dozoBotOrGroupOnly,
  dozoChatThreadId,
  dozoMainChatOnly,
  dozoMeetingTarget,
  dozoOwnSideChat,
  dozoRefuseChatOnGroup,
  dozoSideChatParents,
  isDozoExtraChat,
} from "./dozo-chat-target.js";

const actor = { userId: "me", spaceId: "space-1" } as Actor;
const db = (rows: unknown[]) => ({ $queryRaw: vi.fn(async () => rows) });

describe("which chat of a bot a request names", () => {
  it("is the main chat for botId, or for chatBotId with the main chat's own id", async () => {
    const none = db([]);
    expect(await dozoChatThreadId(none as never, actor, "bot-1", "main", {})).toBe("main");
    expect(
      await dozoChatThreadId(none as never, actor, "bot-1", "main", {
        chatBotId: "bot-1",
        chatId: "main",
      }),
    ).toBe("main");
    expect(none.$queryRaw).not.toHaveBeenCalled();
  });

  it("is the bot's open extra chat in the caller's Space, or not found, never the main chat", async () => {
    const found = db([{ threadId: "chat-1" }]);
    const named = { chatBotId: "bot-1", chatId: "chat-1" };
    expect(await dozoChatThreadId(found as never, actor, "bot-1", "main", named)).toBe("chat-1");
    expect(found.$queryRaw.mock.calls[0]!.slice(1)).toEqual(["chat-1", "bot-1", "space-1", false]);
    await dozoChatThreadId(found as never, actor, "bot-1", "main", named, {
      includeArchived: true,
    });
    expect(found.$queryRaw.mock.calls[1]!.slice(1)).toEqual(["chat-1", "bot-1", "space-1", true]);
    await expect(
      dozoChatThreadId(db([]) as never, actor, "bot-1", "main", named),
    ).rejects.toBeInstanceOf(IsolationError);
  });

  it("refuses a chat id beside botId, and chatBotId without a chat", async () => {
    const none = db([{ threadId: "chat-1" }]);
    await expect(
      dozoChatThreadId(none as never, actor, "bot-1", "main", { chatId: "chat-1" }),
    ).rejects.toBeInstanceOf(IsolationError);
    await expect(
      dozoChatThreadId(none as never, actor, "bot-1", "main", { chatBotId: "bot-1" }),
    ).rejects.toBeInstanceOf(IsolationError);
    await expect(
      dozoChatThreadId(none as never, actor, "bot-1", "main", {
        chatBotId: "other",
        chatId: "main",
      }),
    ).rejects.toBeInstanceOf(IsolationError);
    expect(none.$queryRaw).not.toHaveBeenCalled();
  });

  it("is never a group's", () => {
    expect(() => dozoRefuseChatOnGroup({ chatId: "chat-1" })).toThrow(IsolationError);
    expect(() => dozoRefuseChatOnGroup({ chatBotId: "bot-1" })).toThrow(IsolationError);
    expect(() => dozoRefuseChatOnGroup({})).not.toThrow();
  });
});

describe("a side chat of a message in one of a bot's chats", () => {
  it("may branch off the main chat or the bot's extra chats in this Space, open ones unless asked", async () => {
    const found = db([{ threadId: "chat-1" }, { threadId: "chat-2" }]);
    const parents = (options?: { includeArchived?: boolean }) =>
      dozoSideChatParents(found as never, "space-1", "bot-1", "main", options);
    expect(await parents()).toEqual({ in: ["main", "chat-1", "chat-2"] });
    await parents({ includeArchived: true });
    expect(found.$queryRaw.mock.calls.map((call) => call.slice(1))).toEqual([
      ["bot-1", "space-1", false],
      ["bot-1", "space-1", true],
    ]);
  });

  it("is the caller's own only when the database finds it for them, this bot and this Space", async () => {
    const found = db([{ botId: "bot-1", archivedAt: null, visible: true, role: "member" }]);
    found.$queryRaw
      .mockResolvedValueOnce([{ threadId: "parent" }])
      .mockResolvedValueOnce([{ id: "bot-1" }]);
    expect(await dozoOwnSideChat(found as never, actor, "bot-1", "side-1")).toBe(true);
    expect(found.$queryRaw.mock.calls[0]!.slice(1)).toEqual(["side-1", "space-1", "me"]);
    expect(found.$queryRaw.mock.calls[1]!.slice(1)).toContainEqual(["bot-1"]);
    expect(found.$queryRaw.mock.calls[2]!.slice(1)).toContain("parent");
    const other = db([]);
    expect(await dozoOwnSideChat(other as never, actor, "bot-1", "side-1")).toBe(false);
    expect(other.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("refuses a hidden side upload instead of treating it as an upload to the main chat", async () => {
    const check = (parent: object | null) => {
      const found = db(
        parent ? [{ botId: "bot-1", visible: true, role: "member", ...parent }] : [],
      );
      found.$queryRaw
        .mockResolvedValueOnce([{ threadId: "parent" }])
        .mockResolvedValueOnce([{ id: "bot-1" }]);
      return dozoOwnSideChat(found as never, actor, "bot-1", "side-1");
    };
    for (const hidden of [
      null,
      { archivedAt: new Date(0) },
      { botId: "other" },
      { visible: false },
    ])
      await expect(check(hidden)).rejects.toBeInstanceOf(IsolationError);
    expect(await check({ visible: false, role: "owner" })).toBe(true);
  });
});

describe("where a recorded meeting goes", () => {
  const main = {
    kind: "bot" as const,
    botId: "bot-1",
    threadId: "main",
    bot: { conversationMode: "shared" },
  };
  const recorded = { meetingTranscript: "Ship on Monday.", expectedThreadId: "chat-1" };

  it("is the open extra chat it was recorded in", async () => {
    const found = db([{ name: "Garden", archived: false }]);
    expect(await dozoMeetingTarget(found as never, actor, recorded, main)).toEqual({
      ...main,
      threadId: "chat-1",
    });
    expect(found.$queryRaw.mock.calls[0]!.slice(1)).toEqual(
      expect.arrayContaining(["chat-1", "bot-1", "space-1"]),
    );
  });

  it("is never an archived chat or one that is not the bot's, nor another send's", async () => {
    expect(await dozoMeetingTarget(db([]) as never, actor, recorded, main)).toBe(main);
    const archived = db([{ name: "Garden", archived: true }]);
    expect(await dozoMeetingTarget(archived as never, actor, recorded, main)).toBe(main);
    const unread = db([{ name: "Garden", archived: false }]);
    const typed = { expectedThreadId: "chat-1" };
    expect(await dozoMeetingTarget(unread as never, actor, typed, main)).toBe(main);
    const shown = { ...recorded, expectedThreadId: "main" };
    expect(await dozoMeetingTarget(unread as never, actor, shown, main)).toBe(main);
    expect(unread.$queryRaw).not.toHaveBeenCalled();
  });

  it("never redirects a private member's meeting to a remembered shared chat", async () => {
    const found = db([{ name: "Garden", archived: false }]);
    const own = { ...main, threadId: "member", bot: { conversationMode: "private" } };
    expect(await dozoMeetingTarget(found as never, actor, recorded, own)).toBe(own);
    expect(found.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("what only a bot's main chat does", () => {
  const bot = { thread: { id: "main" } };
  it("refuses an extra chat with a stable code and lets the main chat and groups through", () => {
    expect(isDozoExtraChat({ kind: "bot", threadId: "chat-1", bot })).toBe(true);
    expect(isDozoExtraChat({ kind: "bot", threadId: "main", bot })).toBe(false);
    expect(isDozoExtraChat({ kind: "group", threadId: "g" })).toBe(false);
    expect(() =>
      dozoMainChatOnly({ kind: "bot", threadId: "chat-1", bot }, "Clearing a chat"),
    ).toThrow(DozoExtraChatUnsupportedError);
    try {
      dozoMainChatOnly({ kind: "bot", threadId: "chat-1", bot }, "Clearing a chat");
    } catch (error) {
      expect(error).toMatchObject({
        kind: "BAD_REQUEST",
        code: "dozo_extra_chat_unsupported",
        message: "Clearing a chat works in a bot's main chat only.",
      });
    }
    expect(() => dozoMainChatOnly({ kind: "bot", threadId: "main", bot }, "x")).not.toThrow();
  });
});

describe("a route that reads its bot or group itself", () => {
  it("refuses a bot's extra chat, and takes a bot or a group", () => {
    for (const input of [
      { chatBotId: "bot-1", chatId: "c" },
      { chatId: "c" },
      { chatBotId: "b" },
    ]) {
      expect(() => dozoBotOrGroupOnly(input)).toThrow(
        expect.objectContaining({ kind: "BAD_REQUEST", code: "dozo_extra_chat_not_a_target" }),
      );
    }
    const input = {};
    expect(dozoBotOrGroupOnly(input)).toBe(input);
  });
});

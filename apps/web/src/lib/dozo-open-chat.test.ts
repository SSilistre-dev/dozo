import { afterEach, describe, expect, it } from "vitest";
import {
  chatThreadKey,
  dozoChatOf,
  dozoChatSearch,
  dozoExtraChatOpen,
  dozoOpenChat,
  dozoTargetDraftKey,
  setDozoOpenChat,
  shownBotThreadId,
} from "./dozo-open-chat";

afterEach(() => setDozoOpenChat(null));

describe("the open extra chat", () => {
  it("is nothing on a main chat, and keeps the main chat's composer key", () => {
    expect(dozoOpenChat()).toBeNull();
    expect(dozoExtraChatOpen()).toBe(false);
    expect(dozoChatOf("bot-1")).toEqual({});
    expect(shownBotThreadId("bot-1", null, "main-1")).toBe("main-1");
    expect(shownBotThreadId("bot-1", { botId: "bot-1", threadId: "own-1" }, "main-1")).toBe(
      "own-1",
    );
    expect(chatThreadKey("bot:bot-1", "main-1")).toBe("bot:bot-1:main-1");
  });

  it("gives each extra chat its own composer key, so a draft never moves between chats", () => {
    setDozoOpenChat({ botId: "bot-1", chatId: "chat-1" });
    expect(dozoOpenChat()).toEqual({ botId: "bot-1", chatId: "chat-1" });
    expect(dozoExtraChatOpen()).toBe(true);
    expect(dozoExtraChatOpen("bot-1")).toBe(true);
    expect(dozoExtraChatOpen("bot-2")).toBe(false);
    expect(dozoChatOf("bot-1")).toEqual({ chatId: "chat-1" });
    expect(dozoChatOf(undefined)).toEqual({});
    expect(shownBotThreadId("bot-1", null, "main-1")).toBe("chat-1");
    expect(chatThreadKey("bot:bot-1", "chat-1")).toBe("bot:bot-1:chat:chat-1:chat-1");
    // Another bot's key, and a group's, is its own.
    expect(shownBotThreadId("bot-2", null, "main-2")).toBe("main-2");
    expect(chatThreadKey("bot:bot-2", "main-2")).toBe("bot:bot-2:main-2");
    expect(chatThreadKey("group:group-1", undefined)).toBe("group:group-1");
  });

  it("gives a cart its chat's composer key, also when its target names an extra chat", () => {
    expect(dozoTargetDraftKey({ botId: "bot-1" })).toBe("bot:bot-1");
    setDozoOpenChat({ botId: "bot-1", chatId: "chat-1" });
    const extra = { chatBotId: "bot-1", chatId: "chat-1" } as unknown as { botId: string };
    expect(dozoTargetDraftKey(extra)).toBe("bot:bot-1:chat:chat-1");
  });

  it("remembers the extra chat in the address the app reopens, never in another bot's", () => {
    expect(dozoChatSearch("bot-1")).toBe("");
    setDozoOpenChat({ botId: "bot-1", chatId: "chat-1" });
    expect(dozoChatSearch("bot-1")).toBe("?chat=chat-1");
    expect(dozoChatSearch("bot-2")).toBe("");
    expect(dozoChatSearch(undefined)).toBe("");
  });
});

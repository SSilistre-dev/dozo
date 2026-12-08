import { describe, expect, it } from "vitest";
import { compactable, contextPercent } from "./dozo-chat-context.js";

describe("contextPercent", () => {
  it("counts cached and uncached input against the window", () => {
    expect(
      contextPercent({ inputTokens: 1_000, cacheReadTokens: 40_000, cacheWriteTokens: 9_000 }, 200_000),
    ).toBe(25);
  });

  it("is unknown without a measured input or a known window, and never above full", () => {
    const usage = { inputTokens: 300_000, cacheReadTokens: null, cacheWriteTokens: null };
    expect(contextPercent(null, 200_000)).toBeNull();
    expect(contextPercent({ ...usage, inputTokens: null }, 200_000)).toBeNull();
    expect(contextPercent(usage, undefined)).toBeNull();
    expect(contextPercent(usage, 200_000)).toBe(100);
  });
});

describe("compactable", () => {
  const thread = {
    botId: "bot",
    memberBotId: null,
    nextMessageSeq: 10,
    historyCompactedUpToSeq: null,
    historyCompactionRetryAfterSeq: null,
  };

  it("offers a bot's chat with messages after its summary", () => {
    expect(compactable(thread)).toBe(true);
    expect(compactable({ ...thread, historyCompactedUpToSeq: 8 })).toBe(true);
  });

  it("refuses an empty or fully summarized chat, a deferred summary and a chat with no bot", () => {
    expect(compactable({ ...thread, nextMessageSeq: 0 })).toBe(false);
    expect(compactable({ ...thread, historyCompactedUpToSeq: 9 })).toBe(false);
    expect(compactable({ ...thread, historyCompactionRetryAfterSeq: 11 })).toBe(false);
    expect(compactable({ ...thread, botId: null })).toBe(false);
  });
});

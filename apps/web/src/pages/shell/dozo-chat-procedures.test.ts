import { appContract } from "@rakazo/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setDozoOpenChat } from "../../lib/dozo-open-chat";
import { dozoChatRpc, OPEN_CHAT_REQUESTS } from "./dozo-bot-chats-data";

// A chat request made with an extra chat open names its bot alone, so one that is not turned into
// the extra chat's acts on the bot's main chat. Every request of the contract is therefore either in
// OPEN_CHAT_REQUESTS or here, with the reason; a new one of upstream's fails this until it is put in
// one of them.
const NOT_THE_OPEN_CHAT: Record<string, string> = {
  sideChats: "side chats branch off the main chat; the shell offers none in an extra chat",
  startSideChat: "side chats branch off the main chat; the shell offers none in an extra chat",
  codeModeActivity: "names the thread itself",
  exportMarkdown: "the fork's Export stands in for it and names the chat itself",
  nativeCalendarPending: "the Mac's calendar is the bot's own, asked by bot and device",
  nativeCalendarClaim: "names the thread itself",
  nativeCalendarResult: "names the thread itself",
  endCall: "a call is the main chat's",
  answerCall: "a call is the main chat's",
  confirmCallAnswer: "a call is the main chat's",
  releaseCallAnswer: "a call is the main chat's",
  declineCall: "a call is the main chat's",
  clear: "asked from the bot's row or panel about its main chat; an extra chat is archived",
  markRead: "use-chat-read names the open chat; a bot's row is about its main chat",
  markUnread: "use-chat-read names the open chat; a bot's row is about its main chat",
  snooze: "asked from a chat's row, which names its chat",
  mute: "a bot's mute is the member's switch for the bot, like bots.update's notifyOnFinish",
};

afterEach(() => setDozoOpenChat(null));

describe("the chat requests", () => {
  it("are each about the open chat or not, on purpose", () => {
    const listed = [...OPEN_CHAT_REQUESTS, ...Object.keys(NOT_THE_OPEN_CHAT)];
    expect(listed.sort()).toEqual(Object.keys(appContract.threads).sort());
  });

  it.each([...OPEN_CHAT_REQUESTS])("sends %s to the extra chat on screen", (name) => {
    setDozoOpenChat({ botId: "bot-1", chatId: "chat-1" });
    const call = vi.fn();
    dozoChatRpc({ threads: { [name]: call } }).threads[name]?.({ botId: "bot-1" });
    expect(call).toHaveBeenCalledWith({ chatBotId: "bot-1", chatId: "chat-1" });
  });
});

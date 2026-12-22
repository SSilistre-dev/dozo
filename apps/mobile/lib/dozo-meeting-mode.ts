import type { Bot } from "@rakazo/contracts";
import { rpcQuery } from "./query/query";
import { useScreenQuery } from "./query/screen-query";

/**
 * How a meeting recorded from one of a bot's extra chats is sent: every member sees an extra chat,
 * also a private bot's, so it is a shared one. Empty for the bot's main chat, whose own mode holds,
 * and until the server lists the thread as an open chat of the bot: sending then stays off, as
 * upstream leaves it for a thread it does not know.
 */
export function useDozoMeetingMode(
  bot: { id: string; threadId: string } | undefined,
  threadId: string | undefined,
): { conversationMode?: Bot["conversationMode"] } {
  const botId = bot && threadId && threadId !== bot.threadId ? bot.id : "";
  const chats = useScreenQuery(rpcQuery("dozoChats/list", { botId }), {
    enabled: Boolean(botId),
  }).data?.chats;
  return botId && chats?.some((chat) => chat.id === threadId) ? { conversationMode: "shared" } : {};
}

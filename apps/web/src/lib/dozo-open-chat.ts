import {
  shownBotThreadId as upstreamThreadId,
  chatThreadKey as upstreamThreadKey,
} from "@rakazo/core";

/**
 * The bot's extra chat the shell shows, if any: set while the shell's wrapper renders
 * (`useDozoOpenChat` in `pages/shell/dozo-bot-chats.tsx`), read by what keys or targets the chat
 * on screen. The shell is remounted when it changes, so a value read while it is mounted stays.
 */
type OpenChat = { botId: string; chatId: string };

let openChat: OpenChat | null = null;

export function setDozoOpenChat(chat: OpenChat | null): void {
  openChat = chat;
}

/** `{ chatId }` when this bot's extra chat is the open one, for a request about the open chat. */
export function dozoChatOf(botId: string | undefined): { chatId?: string } {
  return openChat && botId && openChat.botId === botId ? { chatId: openChat.chatId } : {};
}

/** True when an extra chat is open, of this bot when one is named. */
export function dozoExtraChatOpen(botId?: string): boolean {
  return Boolean(openChat && (botId === undefined || openChat.botId === botId));
}

/**
 * Upstream's `shownBotThreadId` for a shell that may show an extra chat, which is its own thread.
 * Upstream answers the bot's main thread until the chat's first read arrives; a key made of that
 * changed under a composer already on screen, which came back empty.
 */
export const shownBotThreadId: typeof upstreamThreadId = (botId, snapshot, botThreadId) =>
  dozoChatOf(botId).chatId ?? upstreamThreadId(botId, snapshot, botThreadId);

/**
 * Upstream's `chatThreadKey`, where a chat's unsent words wait, with the open extra chat's id in a
 * bot's key, so a draft or a send waiting to be retried never shows up, or goes out, in another.
 */
export const chatThreadKey: typeof upstreamThreadKey = (chatKey, threadId) => {
  const botId = /^bot:(.+)$/.exec(chatKey)?.[1];
  return upstreamThreadKey(botId ? botChatKey(botId) : chatKey, threadId);
};

function botChatKey(botId: string): string {
  const { chatId } = dozoChatOf(botId);
  return chatId ? `bot:${botId}:chat:${chatId}` : `bot:${botId}`;
}

/**
 * The composer key of the bot chat a request's target names, whether it names the main chat
 * (`botId`) or the open extra chat (`chatBotId` with `chatId`), so a cart finds its own composer.
 */
export function dozoTargetDraftKey(target: { botId: string }): string {
  return botChatKey((target as { chatBotId?: string }).chatBotId ?? target.botId);
}

/** The open extra chat, or null on a main chat or a group. */
export function dozoOpenChat(): OpenChat | null {
  return openChat;
}

/** What the address of this bot's chat carries when its extra chat is the open one, else nothing. */
export function dozoChatSearch(botId: string | undefined): string {
  const { chatId } = dozoChatOf(botId);
  return chatId ? `?chat=${encodeURIComponent(chatId)}` : "";
}

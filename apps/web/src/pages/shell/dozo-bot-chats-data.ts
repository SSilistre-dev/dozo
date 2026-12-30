/** The chat on screen and the bot's chat list: reading, addressing and making chats, no markup. */

import { useLingui } from "@lingui/react/macro";
import type { DozoBotChat } from "@rakazo/contracts";
import { meetingDestination } from "@rakazo/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { toastError } from "../../lib/dozo-error-text";
import { dozoChatOf, dozoOpenChat, setDozoOpenChat } from "../../lib/dozo-open-chat";
import { queryClient, useSave, useSpaceQueries } from "../../lib/query/query";

/** Reads the open chat from the address; the shell wrapper keys the shell by what it returns. */
export function useDozoOpenChat(): string | undefined {
  const { botId } = useParams();
  const [params] = useSearchParams();
  const chatId = (botId && params.get("chat")) || undefined;
  setDozoOpenChat(botId && chatId ? { botId, chatId } : null);
  return chatId;
}

/**
 * The target of a request about this bot's chat on screen: its extra chat as `chatBotId` with
 * `chatId` (never `botId`, which an API from before extra chats would read as the main chat), or
 * its main chat as `botId`.
 */
export function dozoChatTarget(
  botId: string,
): { botId: string } | { chatBotId: string; chatId: string } {
  const chatId = dozoChatOf(botId).chatId;
  return chatId ? { chatBotId: botId, chatId } : { botId };
}

/** The open chat's address in a target of the chat requests, for its cache key. */
export function dozoChatInput<T extends object>(target: T): T {
  const { botId, ...rest } = target as { botId?: unknown };
  return typeof botId === "string" && dozoChatOf(botId).chatId
    ? ({ ...rest, ...dozoChatTarget(botId) } as T)
    : target;
}

/**
 * Where a meeting recorded from the chat on screen goes. Every member sees a bot's extra chat, also
 * a private bot's, so its recording is said to go to a shared chat; upstream knows the main chat
 * only and offers no send from another. It names the extra chat before the chat itself has loaded.
 */
export function dozoMeetingDestination(
  bot: Parameters<typeof meetingDestination>[0],
  shownThreadId?: string,
): ReturnType<typeof meetingDestination> {
  const { chatId } = dozoChatOf(bot.id);
  return chatId
    ? { ...meetingDestination(bot, chatId), conversationMode: "shared" }
    : meetingDestination(bot, shownThreadId);
}

/**
 * The chat requests that act on the chat on screen. A request naming the open chat's bot by
 * `botId` is about the open chat and goes as its `chatBotId` and `chatId`; one naming a chat or a
 * group is left as it is, and so is one naming a side chat, which goes by its bot and its own id
 * whichever chat it was opened in. Clear is not one of them: it is asked from the bot's row or panel, about
 * the bot's main chat (an extra chat is archived, not cleared). Reads and Mark as
 * Unread from the roster go elsewhere (`use-chat-read` rules, the roster's own client), so a menu
 * on the bot's row still acts on its main chat. `dozo-chat-procedures.test.ts` says for every other
 * chat request why it is not here.
 */
export const OPEN_CHAT_REQUESTS: ReadonlySet<string> = new Set([
  "head",
  "get",
  "messages",
  "subscribe",
  "send",
  "sendWithRoutines",
  "react",
  "stop",
  "stopHelper",
  "retry",
  "followUp",
  "answer",
  "answerToolQuestion",
  "skipImage",
  "createReplyPage",
  "diagnose",
  "replies",
  "pins",
  "setPin",
  "cart",
  "addCartItem",
  "clearCart",
]);

export function dozoChatRpc<T extends object>(client: T): T {
  const chat = dozoOpenChat();
  if (!chat) return client;
  const scope = (input: unknown) => {
    if (!input || typeof input !== "object") return input;
    const { botId, ...rest } = input as {
      botId?: string;
      groupId?: string;
      chatBotId?: string;
      chatId?: string;
      sideThreadId?: string;
    };
    return botId === chat.botId &&
      !rest.groupId &&
      !rest.chatBotId &&
      !rest.chatId &&
      !rest.sideThreadId
      ? { ...rest, chatBotId: botId, chatId: chat.chatId }
      : input;
  };
  return new Proxy(client, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (key !== "threads" || !value) return value;
      return new Proxy(value, {
        get(threads, procedure, threadsReceiver) {
          const call = Reflect.get(threads, procedure, threadsReceiver);
          if (typeof procedure !== "string" || !OPEN_CHAT_REQUESTS.has(procedure)) return call;
          if (typeof call !== "function") return call;
          const send = call as (...args: unknown[]) => unknown;
          return (input: unknown, ...rest: unknown[]) => send(scope(input), ...rest);
        },
      });
    },
  });
}

/** Extra chats the app has listed, by id, so an alert or a hit can open the right one. */
const knownChats = new Map<string, string>();

/** Where a chat of a bot lives: its extra chat's address when the thread is one, else the bot's. */
function dozoChatPath(botId: string, threadId?: string | null): string {
  return threadId && knownChats.get(threadId) === botId
    ? `/app/${botId}?chat=${encodeURIComponent(threadId)}`
    : `/app/${botId}`;
}

/**
 * Where an alert opens. Only a bot's own chat has extra chats: the `route` upstream picks for a
 * group or a team-chat conversation stays.
 */
export function dozoAlertRoute(
  alert: { botId?: string; threadId?: string },
  route: string,
): string {
  return alert.botId && route === `/app/${alert.botId}`
    ? dozoChatPath(alert.botId, alert.threadId)
    : route;
}

/** True when an alert about this bot's thread is about the chat on screen. */
export function dozoIsOpenChat(botId: string, threadId: string | undefined): boolean {
  const open = dozoChatOf(botId).chatId;
  if (open) return threadId === open;
  return !threadId || !knownChats.has(threadId);
}

/** The Space's extra chats with the caller's read state; read again on the roster signal. */
export function useDozoBotChats(): DozoBotChat[] {
  const queries = useSpaceQueries();
  const list = useQuery(queries.dozoChats.list.queryOptions({ input: {} }));
  const chats = list.data?.chats ?? [];
  for (const chat of chats) knownChats.set(chat.id, chat.botId);
  return chats;
}

/**
 * Where an address that names no open extra chat of its bot goes instead (an unknown, another
 * bot's or Space's, or an archived chat): the bot's main chat. `undefined` while the chat list has
 * not answered, so the shell does not open, and read, a chat that is not there; `null` to stay
 * (also when the list cannot be read: the chat's own requests then answer for themselves).
 */
export function useDozoChatRedirect(chatId: string | undefined): string | null | undefined {
  const { botId } = useParams();
  const queries = useSpaceQueries();
  const list = useQuery({
    ...queries.dozoChats.list.queryOptions({ input: {} }),
    enabled: Boolean(chatId),
  });
  if (!botId || !chatId || list.isError) return null;
  if (!list.isSuccess) return undefined;
  const known = list.data.chats.some(
    (chat) => chat.id === chatId && chat.botId === botId && !chat.archivedAt,
  );
  if (known) return null;
  // A list read before the chat was made (one kept under no chosen Space, say) is not an answer.
  return list.isFetching ? undefined : `/app/${botId}`;
}

/** Reads the chat lists again; the roster signal carries a change to a chat or its read state. */
export function dozoBotChatsChanged(client = queryClient): Promise<void> {
  return client.invalidateQueries({
    predicate: ({ queryKey: [path] }) =>
      Array.isArray(path) && path.slice(-2).join(".") === "dozoChats.list",
  });
}

export function useListKey() {
  const queries = useSpaceQueries();
  return queries.dozoChats.list.key();
}

/** Creates an extra chat of the bot and opens it. */
export function useNewChat(botId: string) {
  const { t, i18n } = useLingui();
  const navigate = useNavigate();
  const listKey = useListKey();
  return useSave({
    // Named by when it began, so it reads apart from the bot's other chats until it is renamed.
    save: (_: undefined, client) =>
      client.dozoChats.create({
        botId,
        name: i18n.date(new Date(), {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        }),
      }),
    stale: [listKey],
    onSaved: ({ chat }) => navigate(dozoChatAddress(botId, chat.id)),
    onFailed: (error) => toastError(t`Something went wrong. Try again.`, error),
  });
}

export function dozoChatAddress(botId: string, chatId: string) {
  return `/app/${botId}?chat=${encodeURIComponent(chatId)}`;
}

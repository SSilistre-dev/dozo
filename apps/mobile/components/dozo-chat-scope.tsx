import type { DashboardCardItem } from "@rakazo/contracts";
import { useLocalSearchParams, useRouter } from "expo-router";
import type { ReactNode } from "react";
import { useEffect } from "react";
import { ActivityIndicator } from "react-native";
import { useDozoRouteChat } from "../lib/dozo-chat-route";
import { DozoChatContext, dozoChatParam } from "../lib/dozo-chat-target";
import { useMobileTokens } from "../lib/native/native";

/** A dashboard card can answer in its chat only once the card and the route agree. */
export function DozoDashboardChatScope({
  item,
  unavailable,
  children,
}: {
  item: Pick<DashboardCardItem, "botId" | "groupId" | "threadId" | "chatId">;
  unavailable: ReactNode;
  children: (chatId: string | undefined) => ReactNode;
}) {
  const tokens = useMobileTokens();
  const invalid =
    item.chatId !== undefined &&
    (item.groupId !== null || !item.chatId || item.chatId !== item.threadId);
  // Older servers name only the thread. Resolve it just like a notification before mounting
  // the card: both its context read and its answers must wait for the same verified target.
  const route = useDozoRouteChat(invalid || item.groupId ? {} : item);
  if (invalid || route.profile || "sideThreadId" in route) return unavailable;
  if (route.pending) return <ActivityIndicator color={tokens.foreground} />;
  return (
    <DozoChatContext.Provider value={route.chatId}>
      {children(route.chatId)}
    </DozoChatContext.Provider>
  );
}

/**
 * The chat route's own chat. A route holds one chat (a bot's main chat, or one of its extra chats)
 * for as long as it shows it: the chat is passed down from here, not kept in a module, so two
 * routes of one bot stacked on each other each read their own. The screen under it starts over
 * when the route is pointed at another chat (a notification for another chat of the bot reuses
 * the route), so no state, draft or subscription of one chat is carried into the next. A
 * notification about a side chat goes on to that side chat, and one whose chat cannot be told shows
 * the bot's profile instead, never the wrong chat.
 */
export function DozoChatScope({ children }: { children: ReactNode }) {
  const tokens = useMobileTokens();
  const router = useRouter();
  const { botId, chatId, threadId, name } = useLocalSearchParams<{
    botId?: string | string[];
    chatId?: string | string[];
    threadId?: string | string[];
    name?: string | string[];
  }>();
  const route = useDozoRouteChat({ botId, chatId, threadId });
  const profileBot = dozoChatParam(botId);
  const profileName = dozoChatParam(name);
  const sideThreadId = "sideThreadId" in route ? route.sideThreadId : undefined;
  useEffect(() => {
    if (!sideThreadId || !profileBot) return;
    router.replace({
      pathname: "/thread",
      params: { botId: profileBot, sideThreadId, ...(profileName ? { name: profileName } : {}) },
    });
  }, [sideThreadId, profileBot, profileName, router]);
  useEffect(() => {
    if (!route.profile || !profileBot) return;
    router.replace({
      pathname: "/bot-profile",
      params: { botId: profileBot, ...(profileName ? { name: profileName } : {}) },
    });
  }, [route.profile, profileBot, profileName, router]);
  if (route.pending || route.profile) return <ActivityIndicator color={tokens.foreground} />;
  return (
    <DozoChatContext.Provider key={route.chatId ?? "main"} value={route.chatId}>
      {children}
    </DozoChatContext.Provider>
  );
}

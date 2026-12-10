import { useLingui } from "@lingui/react/macro";
import { useRouter } from "expo-router";
import { useDozoNewChat } from "../lib/dozo-bot-chats";
import { useChatExport } from "../lib/dozo-chat-export";
import { dozoChatTarget, useDozoChatId } from "../lib/dozo-chat-target";
import { useDozoChatPins } from "../lib/dozo-message-actions";
import { useDozoTrustActions } from "../lib/dozo-trust-bot";
import type { BotProfileAction } from "./bots/bot-actions-menu";
import { useBotProfileActions as useUpstreamBotProfileActions } from "./bots/bot-profile-menu";
import { useDozoBotActions } from "./dozo-extensions";

export { botProfileMenuOptions } from "./bots/bot-profile-menu";

/**
 * Upstream's profile actions with New chat and Export first, as the web roster menu has them, then
 * Pinned while the chat has pinned messages, Trust this bot again while the bot is marked, then
 * the fork's feature actions (dozo-extensions.tsx). The bot's profile and its chat's header menu
 * both show these; in one of the bot's extra chats, Export and Pinned are about that chat, and
 * upstream's Clear conversation, which clears the bot's main chat only, is left out.
 */
export function useBotProfileActions(botId: string, name: string): BotProfileAction[] {
  const { t } = useLingui();
  const router = useRouter();
  const chatId = useDozoChatId();
  const actions = useUpstreamBotProfileActions(botId, name);
  const exportChat = useChatExport();
  const { threadId, pins } = useDozoChatPins({ botId, chatId });
  const trust = useDozoTrustActions(botId);
  const newChat = useDozoNewChat(botId, name);
  const featureActions = useDozoBotActions(botId, name);
  return [
    {
      id: "newChat",
      text: t`New chat`,
      icon: "square.and.pencil",
      onPress: () => newChat.run(undefined),
    },
    {
      id: "export",
      text: t`Export`,
      icon: "square.and.arrow.up",
      onPress: () => exportChat(dozoChatTarget({ botId, chatId }), name),
    },
    ...(threadId && pins?.length
      ? [
          {
            id: "pinned",
            text: t`Pinned`,
            icon: "pin" as const,
            onPress: () =>
              router.push({
                pathname: "/dozo-pins",
                params: { threadId, botId, ...(chatId ? { chatId } : {}), name },
              }),
          },
        ]
      : []),
    ...trust,
    ...featureActions,
    // Upstream's own Export chat saves the whole chat only; the Export above stands in for it.
    ...actions.filter((action) => action.id !== "export" && !(chatId && action.id === "clear")),
  ];
}

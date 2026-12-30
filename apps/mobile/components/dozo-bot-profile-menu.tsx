import { useLingui } from "@lingui/react/macro";
import { dozoOffersExtraChats } from "@rakazo/contracts";
import { useDozoNewChat } from "../lib/dozo-bot-chats";
import { useChatExport } from "../lib/dozo-chat-export";
import { dozoChatTarget, useDozoChatId } from "../lib/dozo-chat-target";
import { useDozoTrustActions } from "../lib/dozo-trust-bot";
import { useInboxBot } from "../lib/search/search-inbox";
import type { BotProfileAction } from "./bots/bot-actions-menu";
import { useBotProfileActions as useUpstreamBotProfileActions } from "./bots/bot-profile-menu";
import { useDozoBotActions } from "./dozo-extensions";

export { botProfileMenuOptions } from "./bots/bot-profile-menu";

/**
 * Upstream's profile actions with New chat and Export first, as the web roster menu has them, then
 * Trust this bot again while the bot is marked, then the fork's feature actions
 * (dozo-extensions.tsx). The bot's profile and its chat's header menu both show these; in one of
 * the bot's extra chats, Export is about that chat, and upstream's Clear conversation, which clears
 * the bot's main chat only, is left out. A private bot has no New chat.
 */
export function useBotProfileActions(
  ...args: Parameters<typeof useUpstreamBotProfileActions>
): BotProfileAction[] {
  const [botId, name] = args;
  const { t } = useLingui();
  const chatId = useDozoChatId();
  const actions = useUpstreamBotProfileActions(...args);
  const exportChat = useChatExport();
  const trust = useDozoTrustActions(botId);
  const newChat = useDozoNewChat(botId, name);
  const extraChats = dozoOffersExtraChats(useInboxBot(botId));
  const featureActions = useDozoBotActions(botId, name);
  return [
    ...(extraChats
      ? [
          {
            id: "newChat",
            text: t`New chat`,
            icon: "square.and.pencil" as const,
            onPress: () => newChat.run(undefined),
          },
        ]
      : []),
    {
      id: "export",
      text: t`Export`,
      icon: "square.and.arrow.up",
      onPress: () => exportChat(dozoChatTarget({ botId, chatId }), name),
    },
    ...trust,
    ...featureActions,
    // Upstream's own Export chat saves the whole chat only; the Export above stands in for it.
    ...actions.filter((action) => action.id !== "export" && !(chatId && action.id === "clear")),
  ];
}

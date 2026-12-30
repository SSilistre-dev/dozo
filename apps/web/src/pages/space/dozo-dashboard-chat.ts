import type { DashboardCardItem } from "@rakazo/contracts";
import { dashboardThreadTarget } from "@rakazo/core";

type Card = Pick<DashboardCardItem, "botId" | "groupId" | "threadId" | "chatId">;

/** Dashboard links, context reads and answers use the card's address, even after leaving a chat. */
export function dozoDashboardChat(item: Card) {
  if (item.chatId !== undefined) {
    // A contradictory address must never fall back to another conversation.
    if (!item.chatId || item.groupId != null || item.chatId !== item.threadId) return null;
    return {
      target: { chatBotId: item.botId, chatId: item.chatId },
      href: `/app/${encodeURIComponent(item.botId)}?chat=${encodeURIComponent(item.chatId)}`,
    };
  }
  return {
    target: dashboardThreadTarget(item),
    href: item.groupId ? `/app/g/${item.groupId}` : `/app/${item.botId}`,
  };
}

export type DozoDashboardChat = NonNullable<ReturnType<typeof dozoDashboardChat>>;

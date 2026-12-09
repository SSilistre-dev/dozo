import type { DozoWaitingWork } from "@rakazo/contracts";

export type WaitingApproval = DozoWaitingWork["approvals"]["items"][number];

/** Where a waiting card opens, in its Space: its group's chat, the bot's extra chat, or its main one. */
export function waitingApprovalRoute(item: WaitingApproval) {
  const { botId, spaceId, threadId, botName: name } = item;
  if (item.groupId)
    return {
      pathname: "/group-thread" as const,
      params: { groupId: item.groupId, threadId, spaceId },
    };
  const chat = item.chatId ? { chatId: item.chatId } : { threadId };
  return { pathname: "/thread" as const, params: { botId, ...chat, name, spaceId } };
}

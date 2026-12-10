import type { DozoMessagePin } from "@rakazo/contracts";
import { useQuery } from "@tanstack/react-query";
import { useRosterSignals } from "./api/roster-signals";
import { queryClient, rpcQuery } from "./query/query";

// The chat's pins: what reads them, and a pin's line in the pinned list.

export const pinsRead = (threadId: string) => rpcQuery("dozoMessages/pins", { threadId });

/** The chat's pins, newest first; read again on the roster signal a pin change sends. */
export function useDozoPins(threadId: string | undefined): DozoMessagePin[] | undefined {
  const read = pinsRead(threadId ?? "");
  const pins = useQuery({ ...read, enabled: Boolean(threadId), staleTime: Infinity }, queryClient);
  useRosterSignals(
    () => queryClient.invalidateQueries({ queryKey: read.queryKey }),
    Boolean(threadId),
  );
  return pins.data?.pins;
}

/**
 * A bot's or a group's chat and its pins, for the entries that open the pinned list. A bot's extra
 * chat (`chatId`) is its own thread, so it needs no read to find it.
 */
export function useDozoChatPins(target: { botId: string; chatId?: string } | { groupId: string }) {
  const botId = "botId" in target ? target.botId : "";
  const chatId = "botId" in target ? target.chatId : undefined;
  const groupId = "groupId" in target ? target.groupId : "";
  const bot = useQuery(
    { ...rpcQuery("bots/get", { botId }), enabled: Boolean(botId) && !chatId },
    queryClient,
  ).data;
  const groups = useQuery(
    { ...rpcQuery("groups/list"), enabled: Boolean(groupId) },
    queryClient,
  ).data;
  const threadId =
    chatId ?? (botId ? bot?.threadId : groups?.find((group) => group.id === groupId)?.threadId);
  return { threadId, pins: useDozoPins(threadId) };
}

/** A pin's line in the pinned list: its text, else its file, else what kind of message it is. */
export function pinLabel({ preview }: DozoMessagePin, page: string, message: string): string {
  return preview.text || preview.attachment?.name || (preview.page ? page : message);
}

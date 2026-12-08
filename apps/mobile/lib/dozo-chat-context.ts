import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Alert } from "react-native";
import { useRosterSignals } from "./api/roster-signals";
import { errorText } from "./api/user-error";
import { queryClient, rpcQuery, useSave } from "./query/query";

const contextRead = (botId: string, chatId?: string) =>
  rpcQuery("dozoChatContext/get", chatId ? { botId, chatId } : { botId });

/**
 * How full the bot's context was on the chat's latest answer, and Compact context. Read once and
 * again on each roster signal (a finished answer and a finished summary both send one), never on a
 * timer.
 */
export function useDozoChatContext(botId: string, chatId?: string) {
  const { t } = useLingui();
  const read = contextRead(botId, chatId);
  const context = useQuery({ ...read, enabled: Boolean(botId), staleTime: Infinity }, queryClient);
  useRosterSignals(
    () => queryClient.invalidateQueries({ queryKey: read.queryKey }),
    Boolean(botId),
  );
  const compact = useSave({
    save: (_: undefined, send) =>
      send("dozoChatContext/compact", chatId ? { botId, chatId } : { botId }),
    stale: [read.queryKey],
    onFailed: (error) =>
      Alert.alert(t`Could not compact the context`, errorText(error, t`Try again.`)),
  });
  return { context: context.data, compact };
}

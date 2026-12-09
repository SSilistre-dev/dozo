import { useQuery } from "@tanstack/react-query";
import { useRosterSignals, useSpaceChanges } from "./api/roster-signals";
import { queryClient, rpcQuery } from "./query/query";

/**
 * The approvals waiting for the person across their Spaces and their unread chats. Read once and
 * again on each roster or runs signal (a card asked or answered), never on a timer.
 */
export function useDozoWaitingWork(enabled: boolean) {
  const read = rpcQuery("dozoWaitingWork/summary");
  const summary = useQuery({ ...read, enabled, staleTime: Infinity }, queryClient);
  const refresh = () => queryClient.invalidateQueries({ queryKey: read.queryKey });
  useRosterSignals(refresh, enabled);
  useSpaceChanges("runs", refresh, enabled);
  return summary;
}

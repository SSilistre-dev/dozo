import type { Bot, SpaceBot } from "@rakazo/contracts";
import type { Query } from "@tanstack/react-query";
import type { Dispatch, SetStateAction } from "react";
import { forgetClearedThread } from "../../lib/chat/preload-chats";
import { queryClient, scopeIdsFromQueryKey } from "../../lib/query/query";
import type { ThreadState } from "./chat/use-thread-state";

/** Whether a cached read is about this bot: its input names the bot. */
function readsBot(query: Query, botId: string) {
  const options = query.queryKey[1] as
    | { input?: { botId?: unknown; chatBotId?: unknown } }
    | undefined;
  return options?.input?.botId === botId || options?.input?.chatBotId === botId;
}

/**
 * After a bot is deleted: drops it from the roster at once and forgets every read of it. The
 * deletion signals routines and runs to be read again, and until the roster is read again a read
 * still open for the bot (the composer's routine mentions) would ask for it and be refused.
 */
export function dozoForgetBot(
  { id: botId, spaceId }: Pick<SpaceBot, "id" | "spaceId">,
  {
    userId,
    setBots,
    thread,
  }: {
    userId: string | null;
    setBots: Dispatch<SetStateAction<Bot[]>>;
    thread: Pick<ThreadState, "snapshotRef" | "resetHistory" | "commitSnapshot">;
  },
) {
  setBots((current) => current.filter((bot) => bot.id !== botId || bot.spaceId !== spaceId));
  // Leaving the shell saves its open snapshot. Drop it before teardown can put it back.
  const open = thread.snapshotRef.current;
  if (open?.botId === botId && !open.groupId && (!open.spaceId || open.spaceId === spaceId)) {
    thread.resetHistory();
    thread.commitSnapshot(null);
  }
  const predicate = (query: Query) => {
    if (!readsBot(query, botId)) return false;
    const scope = scopeIdsFromQueryKey(query.queryKey);
    return scope.userId === userId && (scope.spaceId === null || scope.spaceId === spaceId);
  };
  void queryClient.cancelQueries({ predicate });
  queryClient.removeQueries({ predicate });
  // Cancel shared prefetches and clear disk even if the next roster request fails.
  return forgetClearedThread(userId, spaceId, { botId });
}

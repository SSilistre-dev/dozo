import type { AuditEventPage } from "@rakazo/contracts";
import { useInfiniteQuery } from "@tanstack/react-query";
import { queryClient, rpcQuery } from "./query/query";

export { dozoActivityAction } from "@rakazo/i18n/dozo-activity-action";

const PAGE_SIZE = 30;

/**
 * The organization's activity log, newest first, a page at a time. The server decides who may read
 * it (owners and admins); for anyone else the read fails and nothing offers it.
 */
export function useDozoActivity() {
  const first = rpcQuery("audit/events", { limit: PAGE_SIZE });
  return useInfiniteQuery(
    {
      queryKey: first.queryKey,
      queryFn: (context) =>
        rpcQuery("audit/events", {
          limit: PAGE_SIZE,
          ...(context.pageParam ? { cursor: context.pageParam } : {}),
        }).queryFn(context as never) as Promise<AuditEventPage>,
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (page: AuditEventPage) => page.nextCursor ?? undefined,
      refetchOnMount: "always",
    },
    queryClient,
  );
}

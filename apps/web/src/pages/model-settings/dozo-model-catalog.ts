import type { ModelCatalogEntry } from "@rakazo/contracts";
import { fetchFresh } from "@rakazo/core/query";
import type { QueryClient } from "@tanstack/react-query";
import { isCancelledError, queryOptions } from "@tanstack/react-query";
import type { SpaceQueries } from "../../lib/query/query";
import { spaceQueries } from "../../lib/query/query";
import type { RpcClient } from "../../lib/query/rpc";
import { selectedSpaceId } from "../../lib/query/rpc";

type CatalogReads = { models: Pick<RpcClient["models"], "forRole"> };
type CatalogRead = () => Promise<ModelCatalogEntry[]>;
/** The two catalogs the server builds: `main` serves the computer list too, `approval` its own. */
type CatalogRole = "main" | "approval";

/** How long a read of a catalog serves the role lists that load after it. */
export const SHARED_CATALOG_MS = 5_000;

/**
 * The main role's list is the chat catalog: the server answers both alike, the person's own CLI
 * models included, so one read serves the Models screen instead of one per list. The approval
 * list adds the decision models and leaves those CLI models out, so it is a read of its own.
 */
function sharedCatalog(queries: SpaceQueries, role: CatalogRole, read: CatalogRead) {
  const { queryKey } = queryOptions({
    queryKey: [...queries.models.forRole.queryKey({ input: { role } }), "shared"],
    queryFn: read,
  });
  return { queryKey, queryFn: read };
}

/**
 * The chat catalog the Models screen loads on every refresh. A refresh after a change must not
 * reuse a read sent before it, so the catalog is read again here.
 */
export async function readChatCatalog(
  queryClient: QueryClient,
  queries: SpaceQueries,
  rpc: CatalogReads,
): Promise<ModelCatalogEntry[]> {
  const read = () => rpc.models.forRole({ role: "main" });
  return fetchFresh(queryClient, sharedCatalog(queries, "main", read));
}

/**
 * One role's catalog. It joins a read of that catalog in flight, or takes one answered moments
 * ago, which is the read the screen's own refresh sent; otherwise it reads the catalog itself.
 * Without a selected space the screen reads through the unscoped client, which answers for the
 * account's own Space.
 */
export async function readRoleCatalog(
  queryClient: QueryClient,
  userId: string,
  spaceId: string,
  rpc: CatalogReads,
  role: CatalogRole,
  now: () => number = Date.now,
): Promise<ModelCatalogEntry[]> {
  const scopes = [spaceQueries(userId, spaceId)];
  // Settings can be bound to another Space while none is selected, so the unscoped read counts
  // only when the account it loaded says it answers for this Space.
  const unscoped = spaceQueries(userId, null);
  if (
    selectedSpaceId() === null &&
    queryClient.getQueryData(unscoped.me.queryKey())?.spaceId === spaceId
  ) {
    scopes.push(unscoped);
  }
  const read = () => rpc.models.forRole({ role, expectedUserId: userId }, { context: { spaceId } });
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await sharedRead(queryClient, scopes, role, read, now, attempt > 0);
    } catch (error) {
      // A refresh after a change cancelled the read this joined, so only a read sent from now on
      // will do: the retry joins the refresh's new read or sends one the refresh then joins.
      if (!isCancelledError(error) || attempt > 0) throw error;
    }
  }
}

function sharedRead(
  queryClient: QueryClient,
  scopes: SpaceQueries[],
  role: CatalogRole,
  read: CatalogRead,
  now: () => number,
  afterChange: boolean,
): Promise<ModelCatalogEntry[]> {
  for (const scope of afterChange ? [] : scopes) {
    const options = sharedCatalog(scope, role, read);
    const state = queryClient.getQueryState(options.queryKey);
    // A fetch with no freshness allowed joins the one in flight.
    if (state?.fetchStatus === "fetching")
      return queryClient.fetchQuery({ ...options, staleTime: 0 });
    // A refresh after a change marks every catalog read before it as out of date.
    if (state?.data && !state.isInvalidated && now() - state.dataUpdatedAt < SHARED_CATALOG_MS) {
      return Promise.resolve(state.data);
    }
  }
  return queryClient.fetchQuery({ ...sharedCatalog(scopes[0]!, role, read), staleTime: 0 });
}

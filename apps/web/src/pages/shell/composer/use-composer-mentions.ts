import { useLingui } from "@lingui/react/macro";
import type { Bot, Connection, ConnectionCatalogItem, Group, Routine } from "@rakazo/contracts";
import {
  buildComposerMentionOptions,
  connectedAppMarks,
  createRoutineMentionBatcher,
  mentionConnectorsFrom,
} from "@rakazo/core";
import { cronLabels } from "@rakazo/i18n/cron";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SpaceQueries } from "../../../lib/query/query";
import { queryClient } from "../../../lib/query/query";
import type { createSpaceRpc } from "../../../lib/query/rpc";

function routineListData(results: Array<{ data?: Routine[] }>) {
  return results.map((result) => result.data);
}

type ComposerConnections = {
  catalog: ConnectionCatalogItem[] | null;
  connections: Connection[] | null;
};
type ConnectedAppMarks = ReturnType<typeof connectedAppMarks>;

function connectedAppMarksOf(data: ComposerConnections | undefined) {
  return data?.catalog && data.connections ? connectedAppMarks(data.catalog, data.connections) : [];
}

function composerConnectionsKey(queries: SpaceQueries) {
  return [...queries.connections.catalog.queryKey({ input: {} }), "with-connections"];
}

/**
 * The connected apps the sidebar footer shows, as the composer or the integrations overlay last
 * reported them. A report with the same apps keeps the current list, so the shell does not redraw.
 */
export function useFooterLogos(queries: SpaceQueries) {
  const [footerLogos, setFooterLogos] = useState(() =>
    connectedAppMarksOf(
      queryClient.getQueryData<ComposerConnections>(composerConnectionsKey(queries)),
    ),
  );
  const reportConnectedApps = useCallback((next: ConnectedAppMarks) => {
    setFooterLogos((current) =>
      current.length === next.length &&
      current.every(
        (mark, index) => mark.name === next[index]?.name && mark.logo === next[index]?.logo,
      )
        ? current
        : next,
    );
  }, []);
  return { footerLogos, reportConnectedApps };
}

/** What the composer can @mention. Its connections also feed the sidebar footer's apps. */
export function useComposerMentions({
  rpc,
  queries,
  bots,
  groups,
  inGroup,
  groupId,
  integrationsOpen,
  initialBotsLoaded,
  onConnectedAppsChange,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  queries: SpaceQueries;
  bots: Bot[];
  groups: Group[];
  inGroup: boolean;
  groupId: string | undefined;
  integrationsOpen: boolean;
  initialBotsLoaded: boolean;
  onConnectedAppsChange: (apps: ConnectedAppMarks) => void;
}) {
  const { i18n } = useLingui();
  const loadRoutineMentions = useMemo(
    () =>
      createRoutineMentionBatcher(
        (botIds, signal) => rpc.routines.listForMentions({ botIds }, { signal }),
        (botId, signal) => rpc.routines.list({ botId }, { signal }),
      ),
    [rpc],
  );
  const routineLists = useQueries({
    queries: bots.map((bot) => ({
      ...queries.routines.list.queryOptions({ input: { botId: bot.id } }),
      queryFn: ({ signal }: { signal: AbortSignal }) => loadRoutineMentions(bot.id, signal),
    })),
    combine: routineListData,
  });
  const mentionRoutines = useMemo(
    () =>
      bots.flatMap((bot, index) =>
        (routineLists[index] ?? []).map((routine) => ({ ...routine, botName: bot.name })),
      ),
    [bots, routineLists],
  );
  const composerConnections = useQuery({
    queryKey: composerConnectionsKey(queries),
    // The catalog call reconciles connection rows, so list them after it.
    queryFn: async () => {
      const catalog = await rpc.connections.catalog({}).catch(() => null);
      const connections = await rpc.connections.list().catch(() => null);
      return { catalog, connections };
    },
    enabled: initialBotsLoaded,
  });
  // Apps can change in the integrations overlay; leaving it refreshes what the composer offers.
  const wasIntegrationsOpen = useRef(integrationsOpen);
  useEffect(() => {
    if (wasIntegrationsOpen.current && !integrationsOpen) {
      void queryClient.invalidateQueries({ queryKey: queries.connections.key() });
    }
    wasIntegrationsOpen.current = integrationsOpen;
  }, [integrationsOpen, queries]);
  // A changed roster refreshes connection data too.
  const mentionBotsKey = useMemo(
    () => bots.map((bot) => `${bot.id}:${bot.name}`).join(","),
    [bots],
  );
  const connectionsRoster = useRef<string | null>(null);
  useEffect(() => {
    if (!initialBotsLoaded) return;
    const previous = connectionsRoster.current;
    connectionsRoster.current = mentionBotsKey;
    if (previous !== null && previous !== mentionBotsKey) void composerConnections.refetch();
  }, [initialBotsLoaded, mentionBotsKey]);
  useEffect(() => {
    if (composerConnections.data?.catalog && composerConnections.data.connections) {
      onConnectedAppsChange(connectedAppMarksOf(composerConnections.data));
    }
  }, [composerConnections.data]);
  const mentionConnectors = useMemo(() => {
    const { catalog, connections } = composerConnections.data ?? {};
    return bots.length === 0 ? [] : mentionConnectorsFrom(connections ?? [], catalog ?? []);
  }, [bots.length, composerConnections.data]);
  const groupMembers = groups.find((group) => group.id === groupId)?.members;
  const composerMentionTargets = useMemo(
    () =>
      buildComposerMentionOptions({
        query: "",
        includeEveryone: inGroup,
        currentGroupId: groupId,
        groupMemberNames: groupMembers?.map((member) => member.name),
        groupMemberBotIds: groupMembers?.map((member) => member.botId),
        bots: bots.map((bot) => ({
          id: bot.id,
          name: bot.name,
          color: bot.color,
          avatarSet: bot.avatarSet,
        })),
        groups: groups.map((group) => ({ id: group.id, name: group.name })),
        routines: mentionRoutines.map((routine) => ({
          id: routine.id,
          name: routine.name,
          crons: routine.crons,
          botId: routine.botId,
          botName: routine.botName,
        })),
        connectors: mentionConnectors,
        cronLabels: cronLabels(i18n.locale),
      }),
    [bots, groupId, groupMembers, groups, i18n.locale, inGroup, mentionConnectors, mentionRoutines],
  );
  return { composerMentionTargets };
}

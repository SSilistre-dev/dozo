import type { VoiceStatus } from "@rakazo/contracts";
import { useQuery } from "@tanstack/react-query";
import type { SpaceQueries } from "../../lib/query/query";

const NO_PROVIDERS: string[] = [];

/** What the space has set up that the shell offers around the chat: messaging and voice. */
export function useShellStatus(queries: SpaceQueries, signedIn: boolean) {
  const messagingStatus = useQuery({
    ...queries.messaging.status.queryOptions(),
    enabled: signedIn,
  }).data;
  const voiceStatus: VoiceStatus | null =
    useQuery(queries.voice.status.queryOptions()).data ?? null;
  return {
    messagingEnabled: messagingStatus?.enabled ?? false,
    messagingProviders: messagingStatus?.providers ?? NO_PROVIDERS,
    voiceStatus,
  };
}

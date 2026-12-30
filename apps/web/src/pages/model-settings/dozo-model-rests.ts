import { useLingui } from "@lingui/react/macro";
import { useNow } from "@rakazo/chat-ui/hooks";
import { dozoRestNote } from "@rakazo/core/dozo-account-settings";
import { useQuery } from "@tanstack/react-query";
import { useQueryUserId } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";

/**
 * Which of the person's models rest now, after their quota ran out or their key was refused
 * (packages/adapters/src/dozo-model-rests.ts), as a model row's secondary line: when it opens
 * again. Read under the model pool's key, so the roster signal a new rest sends reads it again.
 */
export function useDozoRestNote() {
  const { t, i18n } = useLingui();
  const rests = useQuery({
    // The pool's own read, which carries them: one cache entry for both.
    queryKey: ["dozoModelPool", useQueryUserId()],
    queryFn: () => rpc.dozoModelPool.get(),
    refetchOnWindowFocus: "always",
  }).data?.rests;
  const now = useNow(rests?.length ? 60_000 : null);
  return dozoRestNote(rests, now, i18n.locale, (time) => t`Opens at ${time}`);
}

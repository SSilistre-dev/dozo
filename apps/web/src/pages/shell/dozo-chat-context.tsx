import { useLingui } from "@lingui/react/macro";
import { DropdownMenuItem, DropdownMenuSeparator, Progress } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Shrink } from "lucide-react";
import { toastError } from "../../lib/dozo-error-text";
import { useSave, useSpaceQueries } from "../../lib/query/query";

/**
 * In the chat menu: how full the bot's context was on its latest answer, and Compact context, which
 * summarizes the chat so far. Read each time the menu opens; each part shows only when the server
 * backs it.
 */
export function DozoChatContextItems({ botId, chatId }: { botId: string; chatId?: string }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const input = chatId ? { botId, chatId } : { botId };
  const context = useQuery({
    ...queries.dozoChatContext.get.queryOptions({ input }),
    staleTime: 0,
  }).data;
  const compact = useSave({
    save: (_: undefined, rpc) => rpc.dozoChatContext.compact(input),
    stale: [queries.dozoChatContext.get.key({ input })],
    onFailed: (error) => toastError(t`Could not compact the context. Try again.`, error),
  });
  if (!context || (context.percent === null && !context.compactable)) return null;
  return (
    <>
      <DropdownMenuSeparator />
      {context.percent === null ? null : (
        <div className="px-2 py-1.5">
          <div className="flex items-baseline justify-between gap-2 text-body-sm">
            <span className="text-muted-foreground">{t`Context`}</span>
            <span className="tabular-nums text-foreground">{context.percent}%</span>
          </div>
          <Progress value={context.percent} aria-label={t`Context`} className="mt-1.5" />
        </div>
      )}
      {context.compactable ? (
        <DropdownMenuItem disabled={compact.pending} onClick={() => compact.run(undefined)}>
          <Shrink />
          {t`Compact context`}
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

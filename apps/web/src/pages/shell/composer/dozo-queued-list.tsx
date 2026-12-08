import { Trans, useLingui } from "@lingui/react/macro";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Textarea,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ListEnd, MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { errorText, toastError } from "../../../lib/dozo-error-text";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";

type Change =
  | { send: string }
  | { remove: string }
  | { edit: string; text: string }
  | { order: string[] };

/** `ids` with the one at `index` swapped with its neighbour `by` away; unchanged past either end. */
export function moved(ids: readonly string[], index: number, by: -1 | 1): string[] {
  const next = [...ids];
  const other = index + by;
  if (index < 0 || other < 0 || other >= next.length) return next;
  [next[index], next[other]] = [next[other]!, next[index]!];
  return next;
}

function apply(rpc: RpcClient, botId: string, change: Change): Promise<unknown> {
  if ("send" in change) return rpc.dozoQueue.sendQueuedNow({ id: change.send });
  if ("remove" in change) return rpc.dozoQueue.removeQueued({ id: change.remove });
  if ("edit" in change) return rpc.dozoQueue.editQueued({ id: change.edit, text: change.text });
  return rpc.dozoQueue.reorderQueued({ botId, ids: change.order });
}

/**
 * The caller's queued messages in a bot's chat, above its composer, in the order they will be
 * sent. Each can be sent now, edited, moved or removed. Hidden while none waits; read again on the
 * Space's runs signal, which the server sends on every queue change.
 */
export function DozoQueuedList({ botId }: { botId: string }) {
  const { t } = useLingui();
  const queued = useSpaceQueries().dozoQueue.queued;
  const messages = useQuery(queued.queryOptions({ input: { botId } })).data?.messages ?? [];
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const change = useSave({
    save: (next: Change, rpc) => apply(rpc, botId, next),
    stale: [queued.key()],
    onSaved: (_saved, next) => {
      if ("edit" in next) setEditing(null);
    },
    onFailed: (error) => toastError(errorText(error)),
  });
  if (messages.length === 0) return null;
  const ids = messages.map((message) => message.id);
  return (
    <div className="pointer-events-auto bg-background px-3 pb-2 md:px-6">
      <ol
        aria-label={t`Queued`}
        className="mx-auto max-w-[60rem] rounded-[18px] border border-border py-1 dark:bg-card"
      >
        {messages.map((message, index) =>
          editing?.id === message.id ? (
            <li key={message.id} className="px-2 py-1">
              <form
                className="flex items-end gap-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  const text = editing.text.trim();
                  if (text) change.run({ edit: message.id, text });
                }}
              >
                <Textarea
                  autoFocus
                  dir="auto"
                  aria-label={t`Edit`}
                  value={editing.text}
                  onChange={(event) => setEditing({ id: message.id, text: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setEditing(null);
                  }}
                  className="max-h-40 min-h-8 flex-1 py-1"
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="secondary"
                  disabled={change.pending || !editing.text.trim()}
                >
                  <Trans>Save</Trans>
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
                  <Trans>Cancel</Trans>
                </Button>
              </form>
            </li>
          ) : (
            <li key={message.id} className="flex min-h-8 items-center gap-2 ps-3 pe-1 text-body">
              <ListEnd size={14} strokeWidth={1.8} className="shrink-0 text-muted-foreground" />
              <span dir="auto" className="min-w-0 flex-1 truncate">
                {message.text}
              </span>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="shrink-0 text-muted-foreground"
                      aria-label={t`More`}
                      disabled={change.pending}
                    />
                  }
                >
                  <MoreHorizontal />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-[160px]">
                  <DropdownMenuItem onClick={() => change.run({ send: message.id })}>
                    <Trans>Send now</Trans>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setEditing({ ...message })}>
                    <Trans>Edit</Trans>
                  </DropdownMenuItem>
                  {messages.length > 1 ? (
                    <>
                      <DropdownMenuItem
                        disabled={index === 0}
                        onClick={() => change.run({ order: moved(ids, index, -1) })}
                      >
                        <Trans>Move up</Trans>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={index === messages.length - 1}
                        onClick={() => change.run({ order: moved(ids, index, 1) })}
                      >
                        <Trans>Move down</Trans>
                      </DropdownMenuItem>
                    </>
                  ) : null}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => change.run({ remove: message.id })}
                  >
                    <Trans>Remove</Trans>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          ),
        )}
      </ol>
    </div>
  );
}

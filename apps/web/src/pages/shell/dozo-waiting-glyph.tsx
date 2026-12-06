import { useLingui } from "@lingui/react/macro";
import type { DozoQueueItem } from "@rakazo/contracts";
import { opensAtTime, queueLine, queueRows } from "@rakazo/core";
import { runStatusLabel } from "@rakazo/i18n/activity";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import type { ComponentProps } from "react";
import { ActiveBotGlyph } from "../../components/ai/CollaborationMarker";
import { errorText, toastError } from "../../lib/dozo-error-text";
import type { ArtifactTarget } from "../../lib/pages/artifact-open";
import { useSave, useSpaceQueries } from "../../lib/query/query";

type GlyphProps = ComponentProps<typeof ActiveBotGlyph>;

/** One entry per bot: every run of a bot is a working entry, and waiting ones are not more bots. */
const onceEach = (bots: GlyphProps["bots"]) =>
  bots.filter((bot, index) => bots.findIndex((other) => other.botId === bot.botId) === index);

/**
 * The chat's working line. While the caller's own work waits for the bot it says so, what it waits
 * for and, when several wait, its place, or for a run waiting for an account when it goes on; tapping it lists what waits and stops the caller's own.
 * Nothing waits for the caller, nothing changes. The queue is read once and read again when the
 * Space signals a runs change (`spaceChanged`), never on a timer.
 */
export function DozoWaitingGlyph({ bots, label, target }: GlyphProps & { target: ArtifactTarget }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const input = target;
  const queue = useQuery(queries.dozoQueue.list.queryOptions({ input }));
  const cancel = useSave({
    save: (item: DozoQueueItem, rpc) =>
      rpc.dozoQueue.cancelWaiting(
        item.kind === "run" ? { runId: item.id } : { messageId: item.id },
      ),
    stale: [queries.dozoQueue.list.key()],
    onFailed: (error) => toastError(errorText(error)),
  });
  const items = queue.data?.items ?? [];
  const line = queueLine(items, {
    waiting: t`Waiting in line…`,
    after: (name) => t`After ${name}`,
    account: (opensAt) => {
      const time = opensAtTime(opensAt);
      return t`Resumes at ${time}, when the account opens`;
    },
  });
  if (!line) return <ActiveBotGlyph bots={bots} label={label} />;
  const { shown, hidden } = queueRows(items, runStatusLabel("queued"));
  return (
    <Popover>
      <PopoverTrigger className="block max-w-full cursor-pointer text-start">
        <ActiveBotGlyph bots={onceEach(bots)} label={line} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 gap-1 p-1.5">
        {shown.map(({ item, text }) => (
          <div key={item.id} data-row className="flex min-h-8 items-center gap-2 px-2 text-body">
            <span className="w-5 shrink-0 text-muted-foreground tabular-nums">{item.position}</span>
            <span dir="auto" className="min-w-0 flex-1 truncate">
              {text}
            </span>
            {item.mine ? (
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground"
                aria-label={t`Stop`}
                disabled={cancel.pending}
                onClick={() => cancel.run(item)}
              >
                <X size={14} strokeWidth={1.8} />
              </Button>
            ) : null}
          </div>
        ))}
        {hidden > 0 ? <div className="px-2 text-muted-foreground text-label">+{hidden}</div> : null}
      </PopoverContent>
    </Popover>
  );
}

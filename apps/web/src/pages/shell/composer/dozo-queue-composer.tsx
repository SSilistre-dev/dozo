import { useQueryClient } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { useRef } from "react";
import { errorText, toastError } from "../../../lib/dozo-error-text";
import { useSpaceQueries } from "../../../lib/query/query";
import { useSpaceRpc } from "../../../lib/query/space-rpc";
import { Composer as UpstreamComposer } from "./composer";
import { DozoQueueSend } from "./dozo-queue-send";
import { DozoQueuedList } from "./dozo-queued-list";

type Props = ComponentProps<typeof UpstreamComposer>;

/**
 * The bot a composer key names when it is the bot's main chat (`bot:<id>:<thread>`, or `bot:<id>`
 * while no thread is known); otherwise null. An extra chat's key goes on with `:chat:<id>`.
 */
export function queueBotId(draftKey: string): string | null {
  return /^bot:([^:]+)(?::[^:]+)?$/.exec(draftKey)?.[1] ?? null;
}

/**
 * Upstream's chat composer. In a bot's main chat it lists the caller's queued messages above it,
 * and while a turn runs a draft of plain text can be queued (`DozoQueueSend`): the composer's own
 * send then hands the draft to the queue, so it clears, or comes back on a failure, as a send does.
 */
export function Composer(props: Props) {
  const botId = queueBotId(props.draftKey);
  const rpc = useSpaceRpc();
  const queryClient = useQueryClient();
  const queued = useSpaceQueries().dozoQueue.queued;
  const armed = useRef(false);
  const queueable = botId !== null && props.pendingAttachments.length === 0 && !props.replyTarget;
  const queue = (send: () => void) => {
    armed.current = true;
    // The composer calls onSend before its first await, or not at all.
    try {
      send();
    } finally {
      armed.current = false;
    }
  };
  const onSend: Props["onSend"] = (...args) => {
    if (!armed.current || !botId) return props.onSend(...args);
    return rpc.dozoQueue.enqueue({ botId, text: args[0] }).then(
      () => {
        void queryClient.invalidateQueries({ queryKey: queued.key() });
        return true;
      },
      (error: unknown) => {
        toastError(errorText(error));
        return false;
      },
    );
  };
  return (
    <DozoQueueSend.Provider value={queueable ? queue : null}>
      {botId ? <DozoQueuedList botId={botId} /> : null}
      <UpstreamComposer {...props} onSend={onSend} />
    </DozoQueueSend.Provider>
  );
}

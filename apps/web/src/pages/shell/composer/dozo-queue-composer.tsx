import { useQueryClient } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { useRef } from "react";
import { followComposerSend } from "../../../lib/composer/dozo-send-line";
import { errorText, toastError } from "../../../lib/dozo-error-text";
import { useSpaceQueries } from "../../../lib/query/query";
import { useSpaceRpc } from "../../../lib/query/space-rpc";
import { Composer as UpstreamComposer } from "./composer";
import { DozoQueueSend } from "./dozo-queue-send";
import { DozoQueuedList } from "./dozo-queued-list";

type Props = ComponentProps<typeof UpstreamComposer> & {
  /** A side chat's composer: its key names the bot too, but the queue is the main chat's. */
  dozoSideChat?: boolean;
  /**
   * A send of this chat is still on its way. The composer keeps taking messages meanwhile: each
   * waits behind it (`dozo-send-line`); only a stop in progress blocks sending (`sending`).
   */
  dozoSending?: boolean;
};

/**
 * The bot a composer key names when it is the bot's main chat (`bot:<id>`, with its thread after it
 * once known: `bot:<id>:<threadId>`); otherwise null. An extra chat's key is `bot:<id>:chat:...`.
 */
export function queueBotId(draftKey: string): string | null {
  return /^bot:([^:]+)(?::[^:]+)?$/.exec(draftKey)?.[1] ?? null;
}

/**
 * Upstream's chat composer. In a bot's main chat it lists the caller's queued messages above it,
 * and while a turn runs a draft of plain text can be queued (`DozoQueueSend`): the composer's own
 * send then hands the draft to the queue, so it clears, or comes back on a failure, as a send does.
 */
export function Composer({ dozoSideChat = false, dozoSending = false, ...props }: Props) {
  const botId = dozoSideChat ? null : queueBotId(props.draftKey);
  const rpc = useSpaceRpc();
  const queryClient = useQueryClient();
  const queued = useSpaceQueries().dozoQueue.queued;
  const armed = useRef(false);
  // A queued message could reach the server before the send still on its way.
  const queueable =
    botId !== null && props.pendingAttachments.length === 0 && !props.replyTarget && !dozoSending;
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
    if (!armed.current || !botId)
      return followComposerSend(props.draftKey, args[0], props.onSend(...args));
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

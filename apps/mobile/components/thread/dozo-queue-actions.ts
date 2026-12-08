import { t } from "@lingui/core/macro";
import type { RefObject } from "react";
import { createContext, useContext } from "react";
import type { AccessibilityActionEvent } from "react-native";
import { Alert, Platform } from "react-native";
import { useSpaceChanges } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import type { QueuedChange } from "../../lib/dozo-queued";
import { queuedCall } from "../../lib/dozo-queued";
import { showIOSActionSheet } from "../../lib/native/ios-action-sheet";
import { queryClient, rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import type { ThreadComposerHandle } from "../composer/thread-composer";

/**
 * The caller's queued messages in a bot's chat, read once and again on the Space's runs signal
 * (the server sends it on every change to the queue), the changes to them, and `queue`, which
 * moves the composer's text to the end of the queue.
 */
export function useDozoQueued(botId: string, composerRef: RefObject<ThreadComposerHandle | null>) {
  const read = rpcQuery("dozoQueue/queued", { botId });
  const messages = useScreenQuery(read).data?.messages ?? [];
  useSpaceChanges("runs", () => queryClient.invalidateQueries({ queryKey: read.queryKey }), true);
  const stale = [read.queryKey];
  const add = useSave({
    save: (text: string, send) => send("dozoQueue/enqueue", { botId, text }),
    stale,
    // The composer was emptied when the text was queued; a refused one goes back in.
    onFailed: (error, text) => {
      composerRef.current?.insert(text);
      Alert.alert(errorText(error));
    },
  });
  const change = useSave({
    save: (change: QueuedChange, send) => {
      const [path, input] = queuedCall(botId, change);
      return send(path, input);
    },
    stale,
    onFailed: (error) => Alert.alert(errorText(error)),
  });
  function queue() {
    const composer = composerRef.current;
    const text = composer?.snapshot().promptText.trim();
    // One add at a time: a second would be dropped after its text left the composer.
    if (!composer || !text || add.pending) return;
    composer.reset();
    add.run(text);
  }
  return { messages, change, queue };
}

/** The composer's way to queue: set while a turn of the chat's bot is under way, else null. */
export const DozoQueueContext = createContext<(() => void) | null>(null);

/**
 * What the send button adds while a turn runs and the draft is text alone: a long press offers
 * to queue the message or send it now, and assistive tech gets Queue as an action.
 */
export function useDozoQueuePress(ready: boolean, sendNow: () => void) {
  const queue = useContext(DozoQueueContext);
  if (!queue || !ready) return {};
  const queueLabel = t`Queue`;
  const sendLabel = t`Send now`;
  const choose = () => {
    if (Platform.OS === "ios") {
      showIOSActionSheet(
        { options: [queueLabel, sendLabel, t`Cancel`], cancelButtonIndex: 2 },
        (index) => (index === 0 ? queue() : index === 1 ? sendNow() : undefined),
      );
      return;
    }
    Alert.alert(queueLabel, undefined, [
      { text: t`Cancel`, style: "cancel" },
      { text: sendLabel, onPress: sendNow },
      { text: queueLabel, onPress: queue },
    ]);
  };
  return {
    onLongPress: choose,
    accessibilityActions: [{ name: "queue", label: queueLabel }],
    onAccessibilityAction: (event: AccessibilityActionEvent) => {
      if (event.nativeEvent.actionName === "queue") queue();
    },
  };
}

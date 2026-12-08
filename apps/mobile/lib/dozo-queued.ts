import { t } from "@lingui/core/macro";
import type { RefObject } from "react";
import { createContext, useContext } from "react";
import type { AccessibilityActionEvent } from "react-native";
import { Alert, Platform } from "react-native";
import type { ThreadComposerHandle } from "../components/composer/thread-composer";
import { useSpaceChanges } from "./api/roster-signals";
import { errorText } from "./api/user-error";
import { showIOSActionSheet } from "./native/ios-action-sheet";
import { queryClient, rpcQuery, useSave } from "./query/query";
import { useScreenQuery } from "./query/screen-query";

export type QueuedAction = "edit" | "send" | "up" | "down" | "remove";

/** What a queued message's menu offers: a move only where there is a place to move to. */
export function queuedActions(index: number, count: number): QueuedAction[] {
  return [
    "edit",
    "send",
    ...(index > 0 ? (["up"] as const) : []),
    ...(index < count - 1 ? (["down"] as const) : []),
    "remove",
  ];
}

/** The send order after moving one message a place up or down; null when it cannot move. */
export function moveQueued(ids: readonly string[], id: string, by: -1 | 1): string[] | null {
  const from = ids.indexOf(id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  next[from] = ids[to]!;
  next[to] = id;
  return next;
}

type QueuedChange =
  | { kind: "edit"; id: string; text: string }
  | { kind: "send"; id: string }
  | { kind: "remove"; id: string }
  | { kind: "order"; ids: string[] };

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
      switch (change.kind) {
        case "edit":
          return send("dozoQueue/editQueued", { id: change.id, text: change.text });
        case "send":
          return send("dozoQueue/sendQueuedNow", { id: change.id });
        case "remove":
          return send("dozoQueue/removeQueued", { id: change.id });
        case "order":
          return send("dozoQueue/reorderQueued", { botId, ids: change.ids });
      }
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

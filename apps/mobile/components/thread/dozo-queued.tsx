import { MenuView } from "@expo/ui/community/menu";
import { useLingui } from "@lingui/react/macro";
import { THREAD_MESSAGE_TEXT_MAX_LENGTH } from "@rakazo/contracts";
import type { ReactNode, RefObject } from "react";
import { Alert, ScrollView, Text, View } from "react-native";
import { useSpaceChanges } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import type { DozoChatRef } from "../../lib/dozo-chat-target";
import type { QueuedAction, QueuedChange } from "../../lib/dozo-queued";
import { editedQueued, queuedActions, queuedCall, queuedChange } from "../../lib/dozo-queued";
import { useDozoStop } from "../../lib/dozo-stop-run";
import { useMobileTokens, useResolvedAppearance } from "../../lib/native/native";
import { queryClient, rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { useTextEditDialog } from "../bots/profile-edit-dialog";
import type { ThreadComposerHandle } from "../composer/thread-composer";
import { NativeSymbol } from "../native/native-symbol";
import { DozoQueueContext } from "./dozo-queue-actions";
import { DozoStopContext } from "./dozo-stop-button";

/**
 * The caller's queued messages in a bot's chat, read once and again on the Space's runs signal
 * (the server sends it on every change to the queue), the changes to them, and `queue`, which
 * moves the composer's text to the end of the queue.
 */
function useDozoQueued(botId: string, composerRef: RefObject<ThreadComposerHandle | null>) {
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

const IMAGES = {
  edit: "pencil",
  send: "arrow.up",
  up: "chevron.up",
  down: "chevron.down",
  remove: "trash",
} as const satisfies Record<QueuedAction, string>;

type Props = {
  /** The bot of a one-to-one chat; a group or an extra chat has no queue. */
  botId?: string;
  /** A turn of the bot is under way, so the composer offers to queue. */
  running: boolean;
  composerRef: RefObject<ThreadComposerHandle | null>;
  /** The chat on screen, which Stop is sent for. */
  chat: DozoChatRef;
  /** Its runs: Stop is offered while one is working or waiting on the user. */
  snap: Parameters<typeof useDozoStop>[1];
  children: ReactNode;
};

/**
 * Above the composer, the messages the caller queued in the bot's chat, in send order, each with a
 * native menu; and, while a turn runs, the composer's way to queue. Hidden when nothing waits.
 */
export function DozoQueued({ botId, chat, snap, ...props }: Props) {
  const { t } = useLingui();
  const stop = useDozoStop(chat, snap, (error) => Alert.alert(t`Failed to stop`, errorText(error)));
  return (
    <DozoStopContext value={stop}>
      {botId ? <Queued botId={botId} {...props} /> : props.children}
    </DozoStopContext>
  );
}

function Queued({
  botId,
  running,
  composerRef,
  children,
}: Omit<Props, "chat" | "snap"> & { botId: string }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const colorScheme = useResolvedAppearance();
  const { messages, change, queue } = useDozoQueued(botId, composerRef);
  const edit = useTextEditDialog(t`Edit`, THREAD_MESSAGE_TEXT_MAX_LENGTH);
  const titles: Record<QueuedAction, string> = {
    edit: t`Edit`,
    send: t`Send now`,
    up: t`Move up`,
    down: t`Move down`,
    remove: t`Remove`,
  };
  const ids = messages.map((message) => message.id);
  function act(action: QueuedAction, id: string, text: string) {
    const run = (next: QueuedChange | null) => {
      if (next) change.run(next);
    };
    if (action === "edit") edit.ask(text, (next) => run(editedQueued(id, text, next)));
    else run(queuedChange(action, id, ids));
  }
  return (
    <>
      {messages.length ? (
        <ScrollView
          keyboardShouldPersistTaps="handled"
          style={{
            flexGrow: 0,
            flexShrink: 1,
            maxHeight: 176,
            marginTop: 12,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: tokens.border,
            backgroundColor: tokens.card,
          }}
        >
          {messages.map((message, index) => (
            <MenuView
              key={message.id}
              colorScheme={colorScheme}
              actions={queuedActions(index, messages.length).map((action) => ({
                id: action,
                title: titles[action],
                image: IMAGES[action],
                attributes: { destructive: action === "remove", disabled: change.pending },
              }))}
              onPressAction={({ nativeEvent }) =>
                act(nativeEvent.event as QueuedAction, message.id, message.text)
              }
            >
              <View
                accessible
                accessibilityRole="button"
                accessibilityLabel={message.text}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  opacity: change.pending ? 0.5 : 1,
                }}
              >
                <NativeSymbol
                  ios="clock"
                  android="time-outline"
                  size={14}
                  color={tokens.mutedForeground}
                />
                <Text numberOfLines={1} style={{ flex: 1, color: tokens.foreground, fontSize: 14 }}>
                  {message.text}
                </Text>
              </View>
            </MenuView>
          ))}
        </ScrollView>
      ) : null}
      {edit.dialog}
      <DozoQueueContext value={running ? queue : null}>{children}</DozoQueueContext>
    </>
  );
}

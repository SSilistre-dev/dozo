import { MenuView } from "@expo/ui/community/menu";
import { useLingui } from "@lingui/react/macro";
import { THREAD_MESSAGE_TEXT_MAX_LENGTH } from "@rakazo/contracts";
import type { ReactNode, RefObject } from "react";
import { ScrollView, Text, View } from "react-native";
import type { QueuedAction } from "../../lib/dozo-queued";
import { moveQueued, queuedActions } from "../../lib/dozo-queued";
import { useMobileTokens, useResolvedAppearance } from "../../lib/native/native";
import { useTextEditDialog } from "../bots/profile-edit-dialog";
import type { ThreadComposerHandle } from "../composer/thread-composer";
import { NativeSymbol } from "../native/native-symbol";
import { DozoQueueContext, useDozoQueued } from "./dozo-queue-actions";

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
  children: ReactNode;
};

/**
 * Above the composer, the messages the caller queued in the bot's chat, in send order, each with a
 * native menu; and, while a turn runs, the composer's way to queue. Hidden when nothing waits.
 */
export function DozoQueued({ botId, ...props }: Props) {
  return botId ? <Queued botId={botId} {...props} /> : props.children;
}

function Queued({ botId, running, composerRef, children }: Props & { botId: string }) {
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
    if (action === "edit") {
      edit.ask(text, (next) => {
        if (next && next !== text) change.run({ kind: "edit", id, text: next });
      });
    } else if (action === "up" || action === "down") {
      const order = moveQueued(ids, id, action === "up" ? -1 : 1);
      if (order) change.run({ kind: "order", ids: order });
    } else change.run({ kind: action, id });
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

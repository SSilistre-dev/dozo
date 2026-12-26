import { t } from "@lingui/core/macro";
import { createContext, useContext } from "react";
import type { AccessibilityActionEvent } from "react-native";
import { Alert, Platform } from "react-native";
import { showIOSActionSheet } from "../../lib/native/ios-action-sheet";

/** The composer imports Stop with the queue's press from here, in one line. */
export { DozoStopButton } from "./dozo-stop-button";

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

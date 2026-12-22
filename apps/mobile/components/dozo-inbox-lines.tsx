import { StyleSheet, View } from "react-native";
import { useMobileTokens } from "../lib/native/native";
import { DozoAnnouncementLine } from "./dozo-announcement-line";
import { DozoConnectionLine } from "./dozo-connection-line";
import { DozoPastDueLine } from "./dozo-past-due-line";

/**
 * The lines above the chats, each only when there is one. The inbox header floats over the list,
 * so they float under the header, over the page colour, and `onHeight` tells the list how much
 * room they take (none while there is no line). None while the bots are being reordered.
 */
export function DozoInboxLines({
  top,
  hidden,
  loadFailed,
  onHeight,
}: {
  /** Where the inbox header ends. */
  top: number;
  hidden: boolean;
  /** The chats' own load failure is on screen, which says what the connection line would. */
  loadFailed: boolean;
  onHeight: (height: number) => void;
}) {
  const { background } = useMobileTokens();
  return (
    <View
      onLayout={({ nativeEvent }) => onHeight(nativeEvent.layout.height)}
      style={[styles.lines, { top, backgroundColor: background }]}
    >
      {hidden ? null : (
        <>
          <DozoConnectionLine hidden={loadFailed} />
          <DozoPastDueLine />
          <DozoAnnouncementLine />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  lines: { position: "absolute", left: 0, right: 0 },
});

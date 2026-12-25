import { useLingui } from "@lingui/react/macro";
import { createContext, useContext } from "react";
import type { ViewStyle } from "react-native";
import { Pressable, View } from "react-native";
import type { DozoStop } from "../../lib/dozo-stop-run";
import { useMobileTokens } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";

/** Set while a reply runs in the chat on screen (dozo-queued.tsx); the composer's Stop reads it. */
export const DozoStopContext = createContext<DozoStop | null>(null);

/** The composer's Stop, beside Send, in the same 32-point circle with a 44-point target. */
export function DozoStopButton({
  pillStyle,
  hitSlop,
  inset,
}: {
  pillStyle: ViewStyle;
  hitSlop: number;
  inset: number;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const run = useContext(DozoStopContext);
  if (!run) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t`Stop`}
      accessibilityState={{ disabled: run.stopping, busy: run.stopping }}
      disabled={run.stopping}
      hitSlop={hitSlop}
      onPress={run.stop}
      style={{ marginBottom: inset, opacity: run.stopping ? 0.5 : 1 }}
    >
      <View style={{ ...pillStyle, backgroundColor: tokens.muted }}>
        <NativeSymbol ios="stop.fill" android="stop" size={13} color={tokens.foreground} />
      </View>
    </Pressable>
  );
}

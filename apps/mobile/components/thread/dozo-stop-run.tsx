import { useLingui } from "@lingui/react/macro";
import type { LiveThreadRun } from "@rakazo/core";
import { activeThreadRuns, isRunWaitingOnUser, isRunWorking } from "@rakazo/core";
import type { ReactNode } from "react";
import { createContext, useContext, useState } from "react";
import type { ViewStyle } from "react-native";
import { Alert, Pressable, View } from "react-native";
import { errorText } from "../../lib/api/user-error";
import type { DozoChatRef } from "../../lib/dozo-chat-target";
import { dozoChatTarget } from "../../lib/dozo-chat-target";
import { useMobileTokens } from "../../lib/native/native";
import { useSave } from "../../lib/query/query";
import { NativeSymbol } from "../native/native-symbol";

type Stop = { stop: () => void; stopping: boolean };

/** Set while a reply runs in the chat on screen; the composer's Stop reads it. */
const DozoStopContext = createContext<Stop | null>(null);

type Props = DozoChatRef & {
  snap: { run: LiveThreadRun | null; activeRuns?: LiveThreadRun[] } | null | undefined;
  children: ReactNode;
};

/**
 * Stop for the chat on screen, as the web composer has it: offered while any of the chat's runs is
 * working or waiting on the user, and the server decides who may stop it. After a stop is sent,
 * Stop stays disabled until those runs leave the chat; a run started after them can be stopped.
 */
export function DozoStopRun({ snap, children, ...chat }: Props) {
  const { t } = useLingui();
  const runs = activeThreadRuns(snap ?? null)
    .filter((run) => isRunWorking(run.status) || isRunWaitingOnUser(run.status))
    .map((run) => run.id)
    .join(" ");
  const [stopped, setStopped] = useState<string | null>(null);
  const save = useSave({
    save: (_, send) => send("threads/stop", dozoChatTarget(chat)),
    onFailed: (error) => {
      setStopped(null);
      Alert.alert(t`Failed to stop`, errorText(error));
    },
  });
  const value = runs
    ? {
        stopping: stopped === runs,
        stop: () => {
          if (stopped === runs) return;
          setStopped(runs);
          save.run();
        },
      }
    : null;
  return <DozoStopContext value={value}>{children}</DozoStopContext>;
}

/** The composer's Stop, beside Send, in the same 32-point circle with a 44-point target. */
export function DozoStopButton({
  pillStyle,
  hitSlop,
  style,
}: {
  pillStyle: ViewStyle;
  hitSlop: number;
  style: ViewStyle;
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
      style={{ ...style, opacity: run.stopping ? 0.5 : 1 }}
    >
      <View style={{ ...pillStyle, backgroundColor: tokens.muted }}>
        <NativeSymbol ios="stop.fill" android="stop" size={13} color={tokens.foreground} />
      </View>
    </Pressable>
  );
}

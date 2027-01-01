import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState, Modal, Platform, StyleSheet, View } from "react-native";
import { FullWindowOverlay } from "react-native-screens";
import {
  appLockState,
  authenticateAppLock,
  noteAppAway,
  noteAppBack,
  releaseAppLock,
  subscribeAppLock,
} from "../lib/dozo-app-lock";
import { useMobileTokens } from "../lib/native/native";
import { DozoWordmark } from "./dozo-inbox-seigaiha";
import { NativeActionButton } from "./native/native-action-button";

/**
 * The cover the app lock puts over everything: while locked, while the stored choice is still
 * being read, and, with the lock on, whenever the app is not in front, so the app switcher shows
 * no chat. Asks once on its own each time it locks; the button asks again.
 */
export function DozoAppLock({
  ready,
  signedIn,
}: {
  ready: boolean;
  signedIn: boolean | undefined;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const lock = useSyncExternalStore(subscribeAppLock, appLockState);
  const [appState, setAppState] = useState(AppState.currentState);
  const asked = useRef(false);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      setAppState(next);
      if (next === "background") noteAppAway(Date.now());
      if (next === "active") noteAppBack(Date.now());
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (signedIn === false) releaseAppLock();
  }, [signedIn]);

  const guarded = signedIn !== false;
  const prompt = t`Unlock`;
  const askNow = ready && guarded && lock.locked && appState === "active";
  useEffect(() => {
    if (!lock.locked) asked.current = false;
    if (!askNow || asked.current) return;
    asked.current = true;
    void authenticateAppLock(prompt);
  }, [lock.locked, askNow, prompt]);

  const covered =
    lock.setting === undefined ||
    (guarded && lock.locked) ||
    (guarded && lock.setting !== null && appState !== "active" && !lock.authenticating);
  if (!ready || !covered) return null;
  return (
    <Cover>
      <View style={[styles.page, { backgroundColor: tokens.background }]}>
        <DozoWordmark />
        {guarded && lock.locked ? (
          <View style={styles.action}>
            <NativeActionButton
              label={prompt}
              busy={lock.authenticating}
              onPress={() => void authenticateAppLock(prompt)}
            />
          </View>
        ) : null}
      </View>
    </Cover>
  );
}

/** iOS: a window above native sheets too. Android: a dialog the back button cannot close. */
function Cover({ children }: { children: ReactNode }) {
  return Platform.OS === "ios" ? (
    <FullWindowOverlay>{children}</FullWindowOverlay>
  ) : (
    <Modal visible animationType="none" statusBarTranslucent onRequestClose={() => undefined}>
      {children}
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    gap: 32,
    padding: 24,
  },
  action: { width: "100%", maxWidth: 360 },
});

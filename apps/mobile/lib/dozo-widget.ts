import { useLingui } from "@lingui/react/macro";
import { bestEffort } from "@rakazo/logging/best-effort";
import { requireOptionalNativeModule } from "expo-modules-core";
import { useEffect, useMemo, useRef } from "react";
import { Platform } from "react-native";
import { subscribeSessionGeneration } from "./api/session";
import type { DozoWidgetSnapshot, DozoWidgetSourceSpace } from "./dozo-widget-snapshot";
import { dozoWidgetSnapshot, dozoWidgetSnapshotKey } from "./dozo-widget-snapshot";
import { useAppActive } from "./platform/app-foreground";

/** modules/dozo-widget: each call answers whether the App Group's file was written or removed. */
type NativeDozoWidget = {
  write(json: string): Promise<boolean>;
  clear(): Promise<boolean>;
};

// iOS only: Android has no home-screen widget, and an older build has no module.
const native =
  Platform.OS === "ios" ? requireOptionalNativeModule<NativeDozoWidget>("DozoWidget") : null;

const CLEARED = "cleared";
/** What the widget holds now, as far as this process knows: a snapshot key, CLEARED or unknown. */
let held: string | null = null;

function writeWidget(snapshot: DozoWidgetSnapshot, force = false) {
  if (!native) return;
  const key = dozoWidgetSnapshotKey(snapshot);
  if (!force && key === held) return;
  held = key;
  void bestEffort("write the home-screen widget", native.write(JSON.stringify(snapshot))).then(
    (written) => {
      // Unknown again, so the next render tries once more.
      if (written !== true && held === key) held = null;
    },
  );
}

function clearWidget() {
  if (!native || held === CLEARED) return;
  held = CLEARED;
  void bestEffort("clear the home-screen widget", native.clear()).then((cleared) => {
    if (cleared !== true && held === CLEARED) held = null;
  });
}

/**
 * Keeps the home-screen widget in step with the inbox (an anchored rule in app/index.tsx calls it
 * beside the app icon's count). The snapshot is written when its content changes and again when
 * the app comes back to the front, which tells the widget the data is fresh. Any session change
 * (sign-out, another account, another server) clears it at once, so nobody else's bots stay on the
 * phone; signed out, it stays cleared. Writing is a small file in the App Group and never holds up
 * the inbox.
 */
export function useDozoWidgetSnapshot(
  spaces: readonly DozoWidgetSourceSpace[],
  session: { ready: boolean; signedOut: boolean },
) {
  const { t, i18n } = useLingui();
  const needsAnswer = t`Needs an answer`;
  const working = t`Working…`;
  const { ready, signedOut } = session;
  const snapshot = useMemo(
    () =>
      ready
        ? dozoWidgetSnapshot({
            spaces,
            now: Date.now(),
            locale: i18n.locale,
            labels: { needsAnswer, working },
          })
        : null,
    [ready, spaces, i18n.locale, needsAnswer, working],
  );
  useEffect(() => {
    if (snapshot) writeWidget(snapshot);
  }, [snapshot]);
  useEffect(() => {
    if (signedOut) clearWidget();
  }, [signedOut]);
  useEffect(() => subscribeSessionGeneration(clearWidget), []);

  const active = useAppActive();
  const wasActive = useRef(active);
  useEffect(() => {
    const back = active && !wasActive.current;
    wasActive.current = active;
    if (back && snapshot) writeWidget({ ...snapshot, generatedAt: Date.now() }, true);
  }, [active, snapshot]);
}

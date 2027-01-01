import { MenuView } from "@expo/ui/community/menu";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";
import {
  appLockMethod,
  appLockState,
  authenticateAppLock,
  setAppLockSetting,
  subscribeAppLock,
} from "../lib/dozo-app-lock";
import type { DozoAppLockAfter } from "../lib/dozo-app-lock-timing";
import { DOZO_APP_LOCK_AFTER } from "../lib/dozo-app-lock-timing";
import { useResolvedAppearance } from "../lib/native/native";
import { queryClient } from "../lib/query/query";
import { SettingsGroup, SettingsRow, SettingsSwitch } from "./settings/settings-group";

/**
 * This phone's app lock, in General settings. Turning it on asks for Face ID, Touch ID or the
 * passcode first, so nobody locks themselves out. Hidden where the phone has no passcode.
 */
export function DozoAppLockRows() {
  const { t } = useLingui();
  const colorScheme = useResolvedAppearance();
  const lock = useSyncExternalStore(subscribeAppLock, appLockState);
  const { data: method } = useQuery(
    { queryKey: ["dozoAppLockMethod"], queryFn: appLockMethod },
    queryClient,
  );
  if (!method || lock.setting === undefined) return null;
  const ios = Platform.OS === "ios";
  const label =
    method === "face" && ios
      ? t`Lock with Face ID`
      : method === "fingerprint"
        ? ios
          ? t`Lock with Touch ID`
          : t`Lock with fingerprint`
        : t`Lock with passcode`;
  const after = (minutes: DozoAppLockAfter) =>
    minutes === 0 ? t`Immediately` : plural(minutes, { one: "# minute", other: "# minutes" });
  const setting = lock.setting;
  return (
    <SettingsGroup>
      <SettingsSwitch
        label={label}
        value={setting !== null}
        disabled={lock.authenticating}
        onChange={async (on) => {
          if (!on) return setAppLockSetting(null);
          if (await authenticateAppLock(label)) setAppLockSetting(0);
        }}
      />
      {setting !== null ? (
        <MenuView
          title={t`Lock after`}
          colorScheme={colorScheme}
          actions={DOZO_APP_LOCK_AFTER.map((minutes) => ({
            id: String(minutes),
            title: after(minutes),
            state: minutes === setting ? ("on" as const) : ("off" as const),
          }))}
          onPressAction={({ nativeEvent }) =>
            setAppLockSetting(Number(nativeEvent.event) as DozoAppLockAfter)
          }
        >
          <SettingsRow
            accessible
            accessibilityRole="button"
            title={t`Lock after`}
            value={after(setting)}
          />
        </MenuView>
      ) : null}
    </SettingsGroup>
  );
}

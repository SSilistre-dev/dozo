import { MenuView } from "@expo/ui/community/menu";
import { useLingui } from "@lingui/react/macro";
import type { DozoNotifyLevel } from "@rakazo/contracts";
import { DOZO_NOTIFY_LEVELS } from "@rakazo/contracts";
import { useQuery } from "@tanstack/react-query";
import { Alert } from "react-native";
import { errorText } from "../lib/api/user-error";
import { useResolvedAppearance } from "../lib/native/native";
import { dozoPushToken } from "../lib/notifications/dozo-push-token";
import { queryClient, rpcQuery, useSave } from "../lib/query/query";
import { SettingsGroup, SettingsRow } from "./settings/settings-group";

/**
 * How much this phone is pushed, in General settings. Nothing shows where the phone has no push
 * token, since the server could not tell it from the account's other phones.
 */
export function DozoDeviceNotifyRow() {
  const { t } = useLingui();
  const colorScheme = useResolvedAppearance();
  const token = useQuery({ queryKey: ["dozoPushToken"], queryFn: dozoPushToken }, queryClient).data;
  const read = rpcQuery("dozoNotifyLevels/device/get", { token: token ?? "" });
  const current = useQuery({ ...read, enabled: Boolean(token) }, queryClient);
  const save = useSave({
    save: (level: DozoNotifyLevel, send) =>
      send("dozoNotifyLevels/device/set", { token: token ?? "", level }),
    stale: [read.queryKey],
    onFailed: (error) => Alert.alert(t`Could not save`, errorText(error, t`Try again.`)),
  });
  const level = save.pending ? save.input : current.data?.level;
  if (!token || !level) return null;
  const labels: Record<DozoNotifyLevel, string> = {
    all: t`All`,
    needed: t`When I'm needed`,
    off: t`Off`,
  };
  return (
    <SettingsGroup>
      <MenuView
        title={t`Notifications on this device`}
        colorScheme={colorScheme}
        actions={DOZO_NOTIFY_LEVELS.map((id) => ({
          id,
          title: labels[id],
          state: id === level ? ("on" as const) : ("off" as const),
        }))}
        onPressAction={({ nativeEvent }) => save.run(nativeEvent.event as DozoNotifyLevel)}
      >
        <SettingsRow
          accessible
          accessibilityRole="button"
          dimmed={save.pending}
          title={t`Notifications on this device`}
          value={labels[level]}
        />
      </MenuView>
    </SettingsGroup>
  );
}

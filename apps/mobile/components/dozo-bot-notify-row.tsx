import { useLingui } from "@lingui/react/macro";
import { Alert } from "react-native";
import { useRosterSignals } from "../lib/api/roster-signals";
import { errorText } from "../lib/api/user-error";
import { queryClient, rpcQuery, useSave } from "../lib/query/query";
import { useScreenQuery } from "../lib/query/screen-query";
import { SettingsSwitch } from "./settings/settings-group";

/**
 * Under a bot's notifications switch while it is on: whether replies are announced too, or only a
 * question, an approval, a takeover or a failure. Nothing shows until the setting is read.
 */
export function DozoBotNotifyRow({ botId }: { botId: string }) {
  const { t } = useLingui();
  const read = rpcQuery("dozoNotifyLevels/bot/get", { botId });
  const level = useScreenQuery(read).data;
  // A change on another device arrives as a roster signal.
  useRosterSignals(() => queryClient.invalidateQueries({ queryKey: read.queryKey }), true);
  const save = useSave({
    save: (neededOnly: boolean, send) => send("dozoNotifyLevels/bot/set", { botId, neededOnly }),
    stale: [read.queryKey],
    onFailed: (error) => Alert.alert(errorText(error, t`Could not save`)),
  });
  if (!level) return null;
  return (
    <SettingsSwitch
      label={t`Only when I'm needed`}
      value={save.pending ? Boolean(save.input) : level.neededOnly}
      disabled={save.pending}
      onChange={(neededOnly) => save.run(neededOnly)}
    />
  );
}

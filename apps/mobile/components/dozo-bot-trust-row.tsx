import { MenuView } from "@expo/ui/community/menu";
import { useLingui } from "@lingui/react/macro";
import type { DozoBotTrustLevel } from "@rakazo/contracts";
import { DOZO_BOT_TRUST_LEVELS } from "@rakazo/contracts";
import { useQuery } from "@tanstack/react-query";
import { Alert } from "react-native";
import { useRosterSignals } from "../lib/api/roster-signals";
import { errorText } from "../lib/api/user-error";
import { useResolvedAppearance } from "../lib/native/native";
import { queryClient, rpcQuery, useSave } from "../lib/query/query";
import { SettingsGroup, SettingsRow } from "./settings/settings-group";

/**
 * How the bot's actions are approved in your runs of it, in its settings. Only its owner gets the
 * menu; anyone else sees the level as a plain row. Nothing shows until the level is read.
 */
export function DozoBotTrustRow({ botId }: { botId: string }) {
  const { t } = useLingui();
  const colorScheme = useResolvedAppearance();
  const read = rpcQuery("dozoBotTrust/get", { botId });
  const current = useQuery(read, queryClient).data;
  // A save by the owner, on any device, arrives as a roster signal.
  useRosterSignals(() => queryClient.invalidateQueries({ queryKey: read.queryKey }), true);
  const save = useSave({
    save: (level: DozoBotTrustLevel, send) => send("dozoBotTrust/set", { botId, level }),
    stale: [read.queryKey],
    onFailed: (error) => Alert.alert(errorText(error, t`Could not save`)),
  });
  if (!current) return null;
  const level = save.pending && save.input ? save.input : current.level;
  // Trusted is refused while the organization has Never ask off; one set before can be taken away.
  const canTrust = current.canTrust !== false;
  const levels = DOZO_BOT_TRUST_LEVELS.filter(
    (value) => value !== "trusted" || canTrust || value === level,
  );
  const labels: Record<DozoBotTrustLevel, string> = {
    default: t`Default`,
    always_ask: t`Always ask`,
    trusted: t`Trusted`,
  };
  const row = (
    <SettingsRow
      accessible
      accessibilityRole={current.canChange ? "button" : undefined}
      dimmed={save.pending}
      title={t`Approvals`}
      detail={
        level === "trusted" && canTrust
          ? t`Acts without asking. Block rules still apply.`
          : undefined
      }
      value={labels[level]}
    />
  );
  return (
    <SettingsGroup>
      {current.canChange ? (
        <MenuView
          title={t`Approvals`}
          colorScheme={colorScheme}
          actions={levels.map((id) => ({
            id,
            title: labels[id],
            state: id === level ? ("on" as const) : ("off" as const),
          }))}
          onPressAction={({ nativeEvent }) => {
            const next = nativeEvent.event as DozoBotTrustLevel;
            if (next === level) return;
            if (next !== "trusted") return save.run(next);
            // The server still asks for purchases and saved cards in a trusted bot's runs.
            Alert.alert(
              t`Trust this bot?`,
              t`For your own requests, it acts without asking, except for purchases and saved cards.`,
              [
                { text: t`Cancel`, style: "cancel" },
                { text: t`Trust`, onPress: () => save.run(next) },
              ],
            );
          }}
        >
          {row}
        </MenuView>
      ) : (
        row
      )}
    </SettingsGroup>
  );
}

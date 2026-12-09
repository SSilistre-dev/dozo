import { useLingui } from "@lingui/react/macro";
import type { GroupMember } from "@rakazo/contracts";
import { useQuery } from "@tanstack/react-query";
import { Alert, View } from "react-native";
import { useRosterSignals } from "../lib/api/roster-signals";
import { errorText } from "../lib/api/user-error";
import { queryClient, rpcQuery, useSave } from "../lib/query/query";
import type { SettingsTarget } from "../lib/query/settings-target";
import { SettingsGroup } from "./settings/settings-group";
import { MenuPicker } from "./ui/menu-picker";

/**
 * Group settings' leader: the member a message naming nobody goes to alone. Saved on pick, apart
 * from the screen's Save. Nothing shows until the leader is read.
 */
export function DozoGroupLeaderRow({
  groupId,
  members,
  target,
}: {
  groupId: string;
  members: readonly Pick<GroupMember, "botId" | "name">[];
  target?: SettingsTarget;
}) {
  const { t } = useLingui();
  const spaceId = target?.scope === "space" ? target.spaceId : undefined;
  const read = rpcQuery("dozoGroupLeader/get", { groupId }, spaceId);
  const leader = useQuery(read, queryClient).data;
  // A change on another device, or a leader who left the group, arrives as a roster signal.
  useRosterSignals(() => queryClient.invalidateQueries({ queryKey: read.queryKey }), true);
  const save = useSave({
    target,
    save: (botId: string | null, send) => send("dozoGroupLeader/set", { groupId, botId }),
    stale: [read.queryKey],
    onFailed: (error) => Alert.alert(errorText(error, t`Could not save`)),
  });
  if (!leader) return null;
  const value = (save.pending ? save.input : leader.botId) ?? "";
  return (
    <View style={{ marginTop: 16 }}>
      <SettingsGroup footer={t`Gets messages that mention no one`}>
        <MenuPicker
          label={t`Leader`}
          choices={[
            { key: "", label: t`None` },
            ...members.map((member) => ({ key: member.botId, label: member.name })),
          ]}
          value={value}
          disabled={save.pending}
          onChange={(key) => save.run(key || null)}
        />
      </SettingsGroup>
    </View>
  );
}

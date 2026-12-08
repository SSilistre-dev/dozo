import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { toastError } from "../../lib/dozo-error-text";
import { useQueryUserId, useSave } from "../../lib/query/query";
import { useSpaceRpc } from "../../lib/query/space-rpc";
import { SwitchRow } from "./bots/bot-settings-sections";

/**
 * Under a bot's Notifications switch while it is on: whether replies are announced too, or only a
 * question, an approval, a takeover or a failure. Nothing shows until the setting is read. Under
 * the model pool's key, so the roster signal a change sends reads it again on every device.
 */
export function DozoBotNotifyRow({ botId, spaceId }: { botId: string; spaceId: string }) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const key = ["dozoModelPool", "botNotify", useQueryUserId(), spaceId, botId];
  const read = useQuery({
    queryKey: key,
    queryFn: () => rpc.dozoNotifyLevels.bot.get({ botId }),
  }).data;
  const save = useSave({
    save: (neededOnly: boolean, client) => client.dozoNotifyLevels.bot.set({ botId, neededOnly }),
    stale: [key],
    onFailed: (error) => toastError(t`Could not save`, error),
  });
  if (!read) return null;
  return (
    <SwitchRow
      id={`dozo-bot-notify-needed-${botId}`}
      label={t`Only when I'm needed`}
      checked={save.pending ? Boolean(save.input) : read.neededOnly}
      disabled={save.pending}
      onChange={(neededOnly) => save.run(neededOnly)}
    />
  );
}

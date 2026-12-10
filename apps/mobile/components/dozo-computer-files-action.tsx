import { useLingui } from "@lingui/react/macro";
import { useRouter } from "expo-router";
import { rpcQuery } from "../lib/query/query";
import { useScreenQuery } from "../lib/query/screen-query";
import type { BotProfileAction } from "./bots/bot-actions-menu";

/** The profile menu's way to the bot's computer files, once it has a computer the person may read. */
export function useDozoComputerFilesActions(botId: string): BotProfileAction[] {
  const { t } = useLingui();
  const router = useRouter();
  const status = useScreenQuery(rpcQuery("computer/status", { botId }), {
    enabled: Boolean(botId),
  });
  if (!status.data?.computerId) return [];
  return [
    {
      id: "computerFiles",
      text: t`Computer files`,
      icon: "folder",
      onPress: () => router.push({ pathname: "/dozo-computer-files", params: { botId } }),
    },
  ];
}

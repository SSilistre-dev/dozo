import { useLingui } from "@lingui/react/macro";
import { useChatExport } from "../lib/dozo-chat-export";
import { NativeActionButton } from "./native/native-action-button";

/** Group settings' Export. */
export function DozoGroupChatActions({ groupId, name }: { groupId: string; name: string }) {
  const { t } = useLingui();
  const exportChat = useChatExport();
  return (
    <NativeActionButton
      label={t`Export`}
      onPress={() => exportChat({ groupId }, name)}
      style={{ marginTop: 16 }}
    />
  );
}

import { MenuView } from "@expo/ui/community/menu";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Alert, StyleSheet, View } from "react-native";
import { useRosterSignals } from "../lib/api/roster-signals";
import { useResolvedAppearance } from "../lib/native/native";
import type { ScreenHeaderMenuProps } from "../lib/navigation/screen-header";
import { openExternalUrl } from "../lib/platform/open-url";
import { queryClient, rpcQuery, useSave } from "../lib/query/query";
import { NativeSymbol } from "./native/native-symbol";

/** The header's trigger where the system draws no menu of its own. */
function PortPreviewMenu({ label, items, onSelect }: ScreenHeaderMenuProps) {
  const scheme = useResolvedAppearance();
  return (
    <MenuView
      colorScheme={scheme}
      title={label}
      actions={items.map((item) => ({ id: item.id, title: item.label }))}
      onPressAction={({ nativeEvent }) => onSelect(nativeEvent.event)}
    >
      <View accessible accessibilityRole="button" accessibilityLabel={label} style={styles.trigger}>
        <NativeSymbol ios="arrow.up.right.square" android="open-outline" size={20} />
      </View>
    </MenuView>
  );
}

const styles = StyleSheet.create({ trigger: { padding: 12 } });

/**
 * The computer screen's header menu of the web servers the bot opened on its computer, each opened
 * in the system browser. Null (no header item) while the computer is not running or no port is
 * open; reading the ports never wakes the computer, and they are read again on the roster signal.
 */
export function useDozoPortPreviewMenu(botId: string | undefined, running: boolean) {
  const { t } = useLingui();
  const read = rpcQuery("dozoPortPreview/list", { botId: botId ?? "" });
  const enabled = Boolean(botId) && running;
  const list = useQuery({ ...read, enabled, staleTime: Infinity }, queryClient);
  useRosterSignals(() => queryClient.invalidateQueries({ queryKey: read.queryKey }), enabled);
  const open = useSave({
    save: async (port: number, send) => {
      const { url } = await send("dozoPortPreview/open", { botId: botId!, port });
      if (!url) throw new Error("The preview is not available");
      await openExternalUrl(url);
    },
    onFailed: (_error, port) => Alert.alert(t`Could not open port ${port}`),
  });
  const ports = enabled ? (list.data?.ports ?? []) : [];
  if (ports.length === 0) return null;
  return {
    kind: "menu" as const,
    label: t`Open a port`,
    symbol: "arrow.up.right.square" as const,
    items: ports.map((port) => ({ id: String(port), label: t`Open port ${port}` })),
    onSelect: (id: string) => open.run(Number(id)),
    Fallback: PortPreviewMenu,
  };
}

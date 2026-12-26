import { MenuView } from "@expo/ui/community/menu";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { DozoEachResult } from "@rakazo/core";
import { dozoEachCounts, dozoStillSelected } from "@rakazo/core";
import { fontWeight, typeScale } from "@rakazo/ui-tokens";
import { useState } from "react";
import { ActivityIndicator, Alert, Modal, ScrollView, Text, View } from "react-native";
import { useSheetPadding } from "../lib/layout/side-insets";
import { hapticSuccess } from "../lib/native/haptics";
import { useMobileTokens, useResolvedAppearance } from "../lib/native/native";
import { GlassSurface } from "./native/glass-surface";
import { NativeSymbol } from "./native/native-symbol";
import { SheetBar, SheetBarClose } from "./native/sheet-bar";
import { SettingsGroup, SettingsRow } from "./settings/settings-group";

export type DozoBulkSheetRow = { id: string; title: string; detail?: string };

/** One press over the chosen rows; `offered` says whether it can act on the rows chosen. */
export type DozoBulkSheetChoice = {
  id: string;
  title: string;
  offered: (rowIds: readonly string[]) => boolean;
  remove?: true;
};

/**
 * A sheet of rows, each ticked on or off (every one at first), and one native menu of what to do
 * to the ticked ones. A choice not offered on the ticked rows is disabled.
 */
export function DozoBulkSheet({
  rows,
  choices,
  menuTitle,
  busy,
  onRun,
  onClose,
}: {
  rows: readonly DozoBulkSheetRow[];
  choices: readonly DozoBulkSheetChoice[];
  /** The verb on the sheet's menu button, as Answer or Edit. */
  menuTitle: string;
  busy: boolean;
  onRun: (choiceId: string, rowIds: string[]) => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const colorScheme = useResolvedAppearance();
  const sheetPadding = useSheetPadding();
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(rows.map((row) => row.id)),
  );
  const ids = dozoStillSelected(
    rows.map((row) => row.id),
    selected,
  );
  const count = ids.length;
  const tick = (on: boolean) => (
    <NativeSymbol
      ios={on ? "checkmark.circle.fill" : "circle"}
      android={on ? "checkmark-circle" : "ellipse-outline"}
      size={22}
      color={on ? tokens.primary : tokens.mutedForeground}
    />
  );
  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View
        accessibilityViewIsModal
        style={{ flex: 1, backgroundColor: tokens.background, ...sheetPadding }}
      >
        <SheetBar
          leading={<SheetBarClose label={t`Cancel`} disabled={busy} onPress={onClose} />}
          trailing={
            <MenuView
              colorScheme={colorScheme}
              title={menuTitle}
              actions={choices.map((choice) => ({
                id: choice.id,
                title: choice.title,
                attributes: {
                  disabled: busy || !choice.offered(ids),
                  destructive: choice.remove,
                },
              }))}
              onPressAction={({ nativeEvent: { event } }) => {
                const choice = choices.find((candidate) => candidate.id === event);
                if (!choice?.remove) return onRun(event, ids);
                // Every row starts ticked and a removal has no undo, so it is confirmed.
                Alert.alert(
                  choice.title,
                  t`${plural(count, { one: "# selected", other: "# selected" })}`,
                  [
                    { text: t`Cancel`, style: "cancel" },
                    { text: choice.title, style: "destructive", onPress: () => onRun(event, ids) },
                  ],
                );
              }}
            >
              <GlassSurface
                tint={tokens.primary}
                style={{ height: 44, borderRadius: 22, justifyContent: "center" }}
                fallbackStyle={{ backgroundColor: tokens.primary }}
              >
                <View
                  accessible
                  accessibilityRole="button"
                  accessibilityLabel={menuTitle}
                  accessibilityState={{ disabled: busy || count === 0, busy }}
                  style={{ height: 44, paddingHorizontal: 18, justifyContent: "center" }}
                >
                  {busy ? (
                    <ActivityIndicator color={tokens.primaryForeground} />
                  ) : (
                    <Text
                      style={{
                        ...typeScale.body,
                        fontWeight: fontWeight.semibold,
                        color: tokens.primaryForeground,
                      }}
                    >
                      {menuTitle}
                    </Text>
                  )}
                </View>
              </GlassSurface>
            </MenuView>
          }
        />
        <ScrollView contentContainerStyle={{ padding: 20, gap: 24 }}>
          <SettingsGroup>
            <SettingsRow
              title={t`${plural(count, { one: "# selected", other: "# selected" })}`}
              leading={tick(count === rows.length)}
              accessibilityState={{ checked: count === rows.length, disabled: busy }}
              disabled={busy}
              onPress={() =>
                setSelected(new Set(count === rows.length ? [] : rows.map((row) => row.id)))
              }
            />
          </SettingsGroup>
          <SettingsGroup>
            {rows.map((row) => (
              <SettingsRow
                key={row.id}
                testID="dozo-bulk-row"
                title={row.title}
                detail={row.detail}
                leading={tick(selected.has(row.id))}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: selected.has(row.id), disabled: busy }}
                disabled={busy}
                onPress={() => toggle(row.id)}
              />
            ))}
          </SettingsGroup>
        </ScrollView>
      </View>
    </Modal>
  );
}

/** One alert for a whole batch that did not all go through: what was done, and what was not. */
export function dozoBulkAlert(results: readonly DozoEachResult[]) {
  const { done, skipped, closed, refused, failed } = dozoEachCounts(results);
  if (done === results.length) return hapticSuccess();
  const parts = [
    done ? plural(done, { one: "# done", other: "# done" }) : "",
    skipped ? plural(skipped, { one: "# didn't offer this", other: "# didn't offer this" }) : "",
    closed
      ? plural(closed, { one: "# was no longer waiting", other: "# were no longer waiting" })
      : "",
    refused ? plural(refused, { one: "# was refused", other: "# were refused" }) : "",
    failed
      ? plural(failed, { one: "# could not be changed", other: "# could not be changed" })
      : "",
  ].filter(Boolean);
  Alert.alert(parts.join("\n"));
}

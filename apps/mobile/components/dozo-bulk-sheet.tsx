import { MenuView } from "@expo/ui/community/menu";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { DozoBulkChoice, DozoBulkRow, DozoEachResult } from "@rakazo/core";
import { dozoStillSelected } from "@rakazo/core";
import { dozoBulkResultParts } from "@rakazo/i18n/dozo-bulk-result";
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
  rows: readonly DozoBulkRow[];
  choices: readonly DozoBulkChoice[];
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
                title: choice.label,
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
                  choice.label,
                  t`${plural(count, { one: "# selected", other: "# selected" })}`,
                  [
                    { text: t`Cancel`, style: "cancel" },
                    { text: choice.label, style: "destructive", onPress: () => onRun(event, ids) },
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
                title={row.label}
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
  const parts = dozoBulkResultParts(results);
  if (!parts.length) return hapticSuccess();
  Alert.alert(parts.join("\n"));
}

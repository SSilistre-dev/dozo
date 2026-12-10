import type { DozoOrganizationMark } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { Image, StyleSheet } from "react-native";
import { useRosterSignals } from "./api/roster-signals";
import { native, useThemedStyles } from "./native/native";
import { queryClient, rpcQuery } from "./query/query";
import { useScreenQuery } from "./query/screen-query";

export const organizationMarkRead = () => rpcQuery("dozoOrganizationLogo/mark");

/**
 * The logo of the organization the selected Space belongs to, when it has one: read on focus and on
 * each return to the app, and on the roster signal a change sends. Mobile only shows it: the logo
 * is uploaded on the web or desktop app.
 */
function useOrganizationMark(): DozoOrganizationMark | undefined {
  const read = organizationMarkRead();
  const mark = useScreenQuery(read).data;
  useRosterSignals(() => queryClient.invalidateQueries({ queryKey: read.queryKey }), true);
  return mark?.logo ? mark : undefined;
}

/**
 * The Account screen's Organization row icon: the selected Space's organization logo when it has
 * one, else the row's own symbol. Upstream moved organization switching from the home header to
 * this row, so the logo went with it.
 */
export function DozoOrganizationLogo({ fallback }: { fallback: ReactNode }) {
  const styles = useThemedStyles(createStyles);
  const mark = useOrganizationMark();
  if (!mark?.logo) return fallback;
  return (
    <Image
      source={{ uri: mark.logo }}
      accessibilityLabel={mark.name}
      testID="organization-mark"
      style={styles.logo}
    />
  );
}

function createStyles() {
  return StyleSheet.create({
    logo: {
      width: 24,
      height: 24,
      borderRadius: 6,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: native.separator,
    },
  });
}

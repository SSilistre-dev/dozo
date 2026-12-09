import { useLingui } from "@lingui/react/macro";
import { useRouter } from "expo-router";
import { ScrollView, StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { SettingsFooter, SettingsGroup, SettingsRow } from "../components/settings/settings-group";
import { errorText } from "../lib/api/user-error";
import { useDozoWaitingWork } from "../lib/dozo-waiting-work";
import { waitingApprovalRoute } from "../lib/dozo-waiting-route";
import { useSideInsets } from "../lib/layout/side-insets";
import { native, useThemedStyles } from "../lib/native/native";
import { useScreenHeader } from "../lib/navigation/screen-header";

/** The approval cards waiting for the person, newest first; each opens the chat it is in. */
export default function DozoWaiting() {
  const { t } = useLingui();
  const router = useRouter();
  const sideInsets = useSideInsets();
  const styles = useThemedStyles(createStyles);
  const work = useDozoWaitingWork(true);
  useScreenHeader({ title: t`Waiting approvals` });
  const items = work.data?.approvals.items;
  return (
    <SafeAreaView edges={["bottom"]} style={styles.screen}>
      <ScrollView
        style={sideInsets}
        contentContainerStyle={styles.content}
        contentInsetAdjustmentBehavior="automatic"
      >
        {work.isError && !items ? (
          <SettingsFooter>{errorText(work.error, t`Could not load`)}</SettingsFooter>
        ) : items?.length === 0 ? (
          <SettingsFooter>{t`Nothing waiting`}</SettingsFooter>
        ) : (
          <SettingsGroup>
            {items?.map((item) => (
              <SettingsRow
                key={item.runId}
                title={item.title}
                detail={item.botName}
                chevron="right"
                onPress={() => router.push(waitingApprovalRoute(item))}
              />
            ))}
          </SettingsGroup>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function createStyles() {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.groupedPage },
    content: { width: "100%", padding: 20, paddingBottom: 40 },
  });
}

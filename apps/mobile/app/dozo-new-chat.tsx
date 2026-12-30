import { useLingui } from "@lingui/react/macro";
import { dozoOffersExtraChats } from "@rakazo/contracts";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { SettingsFooter, SettingsGroup, SettingsRow } from "../components/settings/settings-group";
import { selectedSpaceId } from "../lib/api/api";
import { useDozoNewChat } from "../lib/dozo-bot-chats";
import { useSideInsets } from "../lib/layout/side-insets";
import { native, useThemedStyles } from "../lib/native/native";
import { useScreenHeader } from "../lib/navigation/screen-header";
import { queryClient, rpcQuery } from "../lib/query/query";
import { selectSpaceAcrossOrganizations } from "../lib/spaces/organizations";

/** Starts the bot's new chat once and puts the chat in this screen's place. */
function StartChat({ botId, name, onFailed }: { botId: string; name: string; onFailed(): void }) {
  const start = useDozoNewChat(botId, name, true);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    start.run(undefined);
  }, [start]);
  useEffect(() => {
    if (start.error) onFailed();
  }, [start.error, onFailed]);
  return <ActivityIndicator style={{ marginTop: 40 }} />;
}

/**
 * A new chat from outside the app (a quick action, Siri, a link): with the bot it names, straight
 * into the chat, in its Space; otherwise a pick of the selected Space's bots that can have one, none
 * when one is all.
 */
export default function DozoNewChat() {
  const { botId, spaceId } = useLocalSearchParams<{ botId?: string; spaceId?: string }>();
  const { t } = useLingui();
  const sideInsets = useSideInsets();
  const styles = useThemedStyles(createStyles);
  useScreenHeader({ title: t`New chat` });
  const [space, setSpace] = useState<"switching" | "ready" | "failed">(() =>
    !spaceId || spaceId === selectedSpaceId() ? "ready" : "switching",
  );
  useEffect(() => {
    if (space !== "switching" || !spaceId) return;
    let active = true;
    void selectSpaceAcrossOrganizations(spaceId).then((switched) => {
      if (active) setSpace(switched && selectedSpaceId() === spaceId ? "ready" : "failed");
    });
    return () => {
      active = false;
    };
  }, [space, spaceId]);
  const bots = useQuery({ ...rpcQuery("bots/list"), enabled: space === "ready" }, queryClient);
  const offered = bots.data?.filter(dozoOffersExtraChats);
  const [picked, setPicked] = useState<string>();
  const [failed, setFailed] = useState(false);
  const only = offered?.length === 1 ? offered[0]?.id : undefined;
  const chosen = failed ? picked : (picked ?? botId ?? only);
  const onFailed = useCallback(() => {
    setPicked(undefined);
    setFailed(true);
  }, []);

  return (
    <SafeAreaView edges={["bottom"]} style={styles.screen}>
      <ScrollView
        style={sideInsets}
        contentContainerStyle={styles.content}
        contentInsetAdjustmentBehavior="automatic"
      >
        {space === "failed" ? (
          <SettingsFooter>{t`Could not switch spaces`}</SettingsFooter>
        ) : space === "switching" ? (
          <ActivityIndicator style={{ marginTop: 40 }} />
        ) : chosen ? (
          <StartChat
            key={chosen}
            botId={chosen}
            name={bots.data?.find((bot) => bot.id === chosen)?.name ?? ""}
            onFailed={onFailed}
          />
        ) : offered?.length === 0 ? (
          <SettingsFooter>{t`No bots`}</SettingsFooter>
        ) : (
          <SettingsGroup>
            {offered?.map((bot) => (
              <SettingsRow
                key={bot.id}
                title={bot.name}
                chevron="right"
                onPress={() => setPicked(bot.id)}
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

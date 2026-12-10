import { useLingui } from "@lingui/react/macro";
import { bestEffort } from "@rakazo/logging/best-effort";
import { useQuery } from "@tanstack/react-query";
import * as Linking from "expo-linking";
import { useEffect } from "react";
import { useRosterSignals } from "../lib/api/roster-signals";
import {
  addShortcutListener,
  refreshSiriShortcuts,
  setShortcutItems,
  setWidgetSnapshot,
  takePendingShortcutUrl,
} from "../lib/dozo-home-screen-native";
import { useSignedIn } from "../lib/dozo-signed-in";
import { DozoTrustBotHost } from "../lib/dozo-trust-bot";
import { useDozoWaitingWork } from "../lib/dozo-waiting-work";
import { useAppForeground } from "../lib/platform/app-foreground";
import { queryClient, rpcQuery } from "../lib/query/query";
import { DozoAppLock } from "./dozo-app-lock";

const open = (url: string) => void bestEffort("open a quick action", Linking.openURL(url));

/**
 * The app lock, and what the phone shows outside the app: the waiting-work widget, the home
 * screen quick actions and the Siri shortcuts, kept to the signed-in person's counts and bots.
 * Signed out, the widget says so and shows no counts.
 */
export function DozoRoot({ ready }: { ready: boolean }) {
  const { t } = useLingui();
  const signedIn = useSignedIn();
  const live = ready && signedIn === true;
  const { data: work, refetch } = useDozoWaitingWork(live);
  // Reading a chat sends no signal; leaving the app re-reads, so the widget shows what is left.
  const foreground = useAppForeground();
  useEffect(() => {
    if (live && !foreground) void refetch();
  }, [live, foreground, refetch]);
  // Signed in, the last counts stay shown until the first read answers.
  const approvals = signedIn === false ? 0 : live ? work?.approvals.count : undefined;
  const unreadChats = signedIn === false ? 0 : live ? work?.unreadChats : undefined;

  useEffect(() => {
    if (signedIn === undefined || approvals === undefined || unreadChats === undefined) return;
    setWidgetSnapshot({
      signedIn,
      approvals,
      unreadChats,
      approvalsUrl: Linking.createURL("dozo-waiting"),
      inboxUrl: Linking.createURL("/"),
    });
    setShortcutItems([
      {
        id: "new-chat",
        title: t`New chat`,
        url: Linking.createURL("dozo-new-chat"),
        icon: "compose",
      },
      {
        id: "approvals",
        title: t`Waiting approvals`,
        ...(approvals > 0 ? { subtitle: String(approvals) } : {}),
        url: Linking.createURL("dozo-waiting"),
        icon: "approval",
      },
    ]);
  }, [signedIn, approvals, unreadChats, t]);

  const botsRead = rpcQuery("bots/list");
  const bots = useQuery({ ...botsRead, enabled: live, staleTime: Infinity }, queryClient).data;
  useRosterSignals(() => queryClient.invalidateQueries({ queryKey: botsRead.queryKey }), live);
  const botsKey = bots?.map((bot) => `${bot.id} ${bot.name}`).join("\n");
  useEffect(() => {
    if (botsKey !== undefined) refreshSiriShortcuts();
  }, [botsKey]);

  // A quick action opens its link the way a widget or a notification link does.
  useEffect(() => {
    if (!ready) return;
    const pending = takePendingShortcutUrl();
    if (pending) open(pending);
    const listener = addShortcutListener(open);
    return () => listener.remove();
  }, [ready]);

  return (
    <>
      <DozoTrustBotHost />
      <DozoAppLock ready={ready} signedIn={signedIn} />
    </>
  );
}

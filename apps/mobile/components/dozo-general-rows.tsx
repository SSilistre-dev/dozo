import { MenuView } from "@expo/ui/community/menu";
import { useLingui } from "@lingui/react/macro";
import { DOZO_DEFAULT_DIGEST_MINUTE } from "@rakazo/contracts";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { Alert } from "react-native";
import { errorText } from "../lib/api/user-error";
import { useDozoActivity } from "../lib/dozo-activity";
import { useFeedbackStatus } from "../lib/dozo-feedback";
import { dateLocaleForUi, useUiLocale } from "../lib/i18n/i18n";
import { useResolvedAppearance } from "../lib/native/native";
import { queryClient, rpcQuery, useSave } from "../lib/query/query";
import { DozoAppLockRows } from "./dozo-app-lock-rows";
import { DozoDeviceNotifyRow } from "./dozo-device-notify-row";
import { DozoQuietHoursRows, HOUR_MINUTES } from "./dozo-general-rows-quiet-hours";
import { SettingsGroup, SettingsRow, SettingsSwitch } from "./settings/settings-group";

/**
 * General settings' rows the web app has there too: the account's quiet hours, in which its
 * routines start nothing, how much this phone is pushed, its daily digest, the organization's activity log for those who may
 * read it, and the access tokens and feedback the web app keeps under Security and its account
 * menu. This phone's app lock sits among them, after its notifications.
 */
export function DozoGeneralRows() {
  return (
    <>
      <DozoQuietHoursRows />
      <DozoDeviceNotifyRow />
      <DozoAppLockRows />
      <DozoDailyDigestRows />
      <DozoActivityRow />
      <DozoTokensAndFeedbackRows />
    </>
  );
}

type Digest = { botId: string; minute: number } | null;

/**
 * Off shows the switch alone, and nothing while this Space has no bot to write it; on adds the
 * time, and the bot when there is more than one to pick.
 */
function DozoDailyDigestRows() {
  const { t } = useLingui();
  const colorScheme = useResolvedAppearance();
  const locale = dateLocaleForUi(useUiLocale());
  const read = rpcQuery("dozoDailyDigest/get");
  const current = useQuery({ ...read, refetchOnMount: "always" }, queryClient);
  const bots = useQuery(rpcQuery("bots/list"), queryClient);
  const save = useSave({
    save: (digest: Digest, send) => send("dozoDailyDigest/set", { digest }),
    stale: [read.queryKey],
    onFailed: (error) =>
      Alert.alert(t`Couldn't update the daily digest`, errorText(error, t`Try again.`)),
  });
  const saved = current.data?.digest ?? null;
  const digest = save.pending
    ? save.input
      ? { ...save.input, botName: saved?.botName ?? "" }
      : null
    : saved;
  // Only a bot this person may give a routine, which the digest is one of.
  const choices = (bots.data ?? []).filter(
    (bot) => bot.canEdit !== false || bot.conversationMode === "private",
  );
  const firstBot = choices[0];
  if (!digest && !firstBot) return null;
  const time = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
  const label = (minute: number) => time.format(new Date(Date.UTC(2000, 0, 1, 0, minute)));
  const minutes =
    digest?.minute == null || HOUR_MINUTES.includes(digest.minute)
      ? HOUR_MINUTES
      : [...HOUR_MINUTES, digest.minute].sort((a, b) => a - b);
  const botOptions = choices.map((bot) => ({ id: bot.id, name: bot.name }));
  if (digest && !botOptions.some((bot) => bot.id === digest.botId))
    botOptions.unshift({ id: digest.botId, name: digest.botName });
  const minute = digest?.minute ?? DOZO_DEFAULT_DIGEST_MINUTE;
  return (
    <SettingsGroup>
      <SettingsSwitch
        label={t`Daily digest`}
        value={digest !== null}
        disabled={!current.data || save.pending}
        onChange={(on) =>
          save.run(
            on && firstBot ? { botId: firstBot.id, minute: DOZO_DEFAULT_DIGEST_MINUTE } : null,
          )
        }
      />
      {digest ? (
        <MenuView
          title={t`Time`}
          colorScheme={colorScheme}
          actions={minutes.map((option) => ({
            id: String(option),
            title: label(option),
            state: option === digest.minute ? ("on" as const) : ("off" as const),
          }))}
          onPressAction={({ nativeEvent }) =>
            save.run({ botId: digest.botId, minute: Number(nativeEvent.event) })
          }
        >
          <SettingsRow
            accessible
            accessibilityRole="button"
            dimmed={save.pending}
            title={t`Time`}
            value={digest.minute == null ? "" : label(digest.minute)}
          />
        </MenuView>
      ) : null}
      {digest && botOptions.length > 1 ? (
        <MenuView
          title={t`Bot`}
          colorScheme={colorScheme}
          actions={botOptions.map((bot) => ({
            id: bot.id,
            title: bot.name,
            state: bot.id === digest.botId ? ("on" as const) : ("off" as const),
          }))}
          onPressAction={({ nativeEvent }) => save.run({ botId: nativeEvent.event, minute })}
        >
          <SettingsRow
            accessible
            accessibilityRole="button"
            dimmed={save.pending}
            title={t`Bot`}
            value={botOptions.find((bot) => bot.id === digest.botId)?.name ?? ""}
          />
        </MenuView>
      ) : null}
    </SettingsGroup>
  );
}

/** Shown once the first page arrives: a refusal means this person may not read the log. */
function DozoActivityRow() {
  const { t } = useLingui();
  const router = useRouter();
  const log = useDozoActivity();
  if (!log.data) return null;
  return (
    <SettingsGroup>
      <SettingsRow
        accessibilityRole="button"
        chevron="right"
        onPress={() => router.push("/dozo-activity")}
        title={t`Activity`}
      />
    </SettingsGroup>
  );
}

/** Access tokens always; Send feedback only where the server takes it, as on the web. */
function DozoTokensAndFeedbackRows() {
  const { t } = useLingui();
  const router = useRouter();
  const feedback = useFeedbackStatus();
  return (
    <SettingsGroup>
      <SettingsRow
        accessibilityRole="button"
        chevron="right"
        onPress={() => router.push("/dozo-access-tokens")}
        title={t`Access tokens`}
      />
      {feedback?.mode ? (
        <SettingsRow
          accessibilityRole="button"
          chevron="right"
          onPress={() => router.push("/dozo-feedback")}
          title={t`Send feedback`}
        />
      ) : null}
    </SettingsGroup>
  );
}

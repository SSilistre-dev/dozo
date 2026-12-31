import type {
  DozoBotTrustLevel,
  DozoQuietRange,
  ListedBot,
  RpcInput,
  RpcOutput,
} from "@rakazo/contracts";
import { DOZO_BOT_TRUST_LEVELS, DOZO_DEFAULT_DIGEST_MINUTE } from "@rakazo/contracts";
import type { DozoQuietDayPreset } from "./dozo-quiet-days.js";
import { dozoQuietDayList, dozoQuietDayPreset } from "./dozo-quiet-days.js";

const HOUR_MINUTES = Object.freeze(Array.from({ length: 24 }, (_, hour) => hour * 60));

/** Keep a time set outside the hourly picker until the person changes it. */
function minuteOptions(current: number | null) {
  return current === null || HOUR_MINUTES.includes(current)
    ? HOUR_MINUTES
    : [...HOUR_MINUTES, current].sort((a, b) => a - b);
}

function minuteLabel(locale: string) {
  // These are local minutes on the account's clock, independent of the device's time zone.
  const format = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  }).format;
  return (minute: number) => format(Date.UTC(2000, 0, 1, 0, minute));
}

type Save<T> = { pending: boolean; input: T | undefined };
export type DozoDigestInput = RpcInput<"dozoDailyDigest/set">["digest"];

export function dozoDailyDigestSettings(
  saved: RpcOutput<"dozoDailyDigest/get">["digest"] | undefined,
  bots: readonly Pick<ListedBot, "id" | "name" | "canEdit" | "conversationMode">[] | undefined,
  save: Save<DozoDigestInput>,
  locale: string,
) {
  const digest = save.pending
    ? save.input
      ? { ...save.input, botName: saved?.botName ?? "" }
      : null
    : (saved ?? null);
  const botOptions = (bots ?? [])
    .filter((bot) => bot.canEdit !== false || bot.conversationMode === "private")
    .map(({ id, name }) => ({ id, name }));
  // A saved bot from another Space stays visible but cannot become the default for a new digest.
  const first = botOptions[0];
  if (!digest && !first) return null;
  if (digest && !botOptions.some((bot) => bot.id === digest.botId))
    botOptions.unshift({ id: digest.botId, name: digest.botName });
  return {
    digest,
    botOptions,
    enable: first ? { botId: first.id, minute: DOZO_DEFAULT_DIGEST_MINUTE } : null,
    minute: digest?.minute ?? DOZO_DEFAULT_DIGEST_MINUTE,
    minutes: minuteOptions(digest?.minute ?? null),
    label: minuteLabel(locale),
  };
}

export function dozoQuietHoursDisplay(
  locale: string,
  presetLabel: Record<DozoQuietDayPreset, string>,
) {
  const label = minuteLabel(locale);
  return {
    span: (range: DozoQuietRange) => `${label(range.startMinute)} – ${label(range.endMinute)}`,
    daysLabel(days: number) {
      const preset = dozoQuietDayPreset(days);
      return preset ? presetLabel[preset] : dozoQuietDayList(days, locale);
    },
    edgeOptions(range: DozoQuietRange, side: "startMinute" | "endMinute") {
      const other = side === "startMinute" ? range.endMinute : range.startMinute;
      return minuteOptions(range[side]).map((minute) => ({
        value: String(minute),
        label: label(minute),
        disabled: minute === other,
      }));
    },
  };
}

export function dozoBotTrustSettings(
  current: RpcOutput<"dozoBotTrust/get"> | undefined,
  save: Save<DozoBotTrustLevel>,
  labels: Record<DozoBotTrustLevel, string>,
) {
  if (!current) return null;
  const level = save.pending && save.input ? save.input : current.level;
  // When the organization disables Never ask, a previous Trusted choice can still be removed.
  const canTrust = current.canTrust !== false;
  const levels = DOZO_BOT_TRUST_LEVELS.filter(
    (value) => value !== "trusted" || canTrust || value === level,
  );
  return {
    level,
    label: labels[level],
    options: levels.map((value) => ({ value, label: labels[value] })),
    canChange: current.canChange,
    actsWithoutAsking: level === "trusted" && canTrust,
  };
}

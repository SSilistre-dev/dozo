import type { DozoCharacter } from "@rakazo/core";
import {
  chatSnoozed,
  dozoBotColor,
  dozoCharacterForLook,
  isRunWaitingOnUser,
  isRunWorking,
} from "@rakazo/core";
import { previewSnippet } from "./messages/preview";

/** Bots the widget lists: the large size shows six rows. */
export const DOZO_WIDGET_MAX_BOTS = 6;
/** Characters of a bot's line; the widget shows at most two lines of it. */
export const DOZO_WIDGET_LINE_MAX = 80;
/** Words of a preview read before the line is cut, as many as the chat list's rows read. */
const PREVIEW_WORDS = 40;

/** What the snapshot reads of a bot in the inbox's lists. */
export type DozoWidgetSourceBot = {
  id: string;
  name: string;
  color: string;
  status: string;
  preview: string;
  updatedAt?: string | null;
  spaceId?: string;
  archivedAt?: string | null;
  snoozedUntil?: string | null;
};
export type DozoWidgetSourceSpace = { id: string; bots: readonly DozoWidgetSourceBot[] };

/** A bot as the widget shows it: its face, its name and the line its chat row already shows. */
export type DozoWidgetBot = {
  botId: string;
  spaceId: string;
  name: string;
  character: DozoCharacter;
  /** The bot's colour as `#rrggbb`, or null for a white bot, drawn in the ink alone. */
  accent: string | null;
  /** The chat row's preview, empty for a bot at work (the widget says "Working…"). */
  line: string;
  /** Its last activity, in milliseconds since 1970. */
  at: number | null;
};

/**
 * What the home-screen widget shows (apps/mobile/ios-widgets/dozo-widget-snapshot.swift reads
 * it). The words come from the app's catalog, so the widget needs no translations of its own.
 */
export type DozoWidgetSnapshot = {
  version: 1;
  generatedAt: number;
  locale: string;
  labels: { needsAnswer: string; working: string };
  waitingCount: number;
  workingCount: number;
  waiting: DozoWidgetBot[];
  working: DozoWidgetBot[];
  others: DozoWidgetBot[];
};

function clip(text: string): string {
  const chars = Array.from(text);
  if (chars.length <= DOZO_WIDGET_LINE_MAX) return text;
  return `${chars
    .slice(0, DOZO_WIDGET_LINE_MAX - 1)
    .join("")
    .trimEnd()}…`;
}

function activity(bot: DozoWidgetSourceBot): number | null {
  const time = bot.updatedAt ? Date.parse(bot.updatedAt) : Number.NaN;
  return Number.isFinite(time) ? time : null;
}

/**
 * The bots waiting on the user first (the one waiting longest on top), then those at work, then
 * the rest (newest first), at most six in all. Archived and snoozed bots are left out, as the app
 * icon's count leaves them out. Group chats are not listed. Nothing but what the chat list already
 * shows goes in: name, face, preview line and time.
 */
export function dozoWidgetSnapshot(input: {
  spaces: readonly DozoWidgetSourceSpace[];
  now: number;
  locale: string;
  labels: DozoWidgetSnapshot["labels"];
}): DozoWidgetSnapshot {
  const bots = input.spaces.flatMap((space) =>
    space.bots
      .filter((bot) => !bot.archivedAt && !chatSnoozed(bot, input.now))
      .map((bot) => ({ bot, spaceId: bot.spaceId ?? space.id, at: activity(bot) })),
  );
  type Listed = (typeof bots)[number];
  const newestFirst = (a: Listed, b: Listed) => (b.at ?? 0) - (a.at ?? 0);
  const waiting = bots.filter(({ bot }) => isRunWaitingOnUser(bot.status));
  const working = bots.filter(({ bot }) => isRunWorking(bot.status));
  const others = bots.filter(
    ({ bot }) => !isRunWaitingOnUser(bot.status) && !isRunWorking(bot.status),
  );
  waiting.sort((a, b) => newestFirst(b, a));
  working.sort(newestFirst);
  others.sort(newestFirst);
  const entry = ({ bot, spaceId, at }: Listed, withLine: boolean): DozoWidgetBot => ({
    botId: bot.id,
    spaceId,
    name: bot.name,
    character: dozoCharacterForLook(bot.id, bot.color),
    accent: dozoBotColor(bot.id, bot.color) ?? null,
    line: withLine ? clip(previewSnippet(bot.preview, PREVIEW_WORDS)) : "",
    at,
  });
  const shownWaiting = waiting.slice(0, DOZO_WIDGET_MAX_BOTS);
  const shownWorking = working.slice(0, DOZO_WIDGET_MAX_BOTS - shownWaiting.length);
  const room = DOZO_WIDGET_MAX_BOTS - shownWaiting.length - shownWorking.length;
  return {
    version: 1,
    generatedAt: input.now,
    locale: input.locale,
    labels: input.labels,
    waitingCount: waiting.length,
    workingCount: working.length,
    waiting: shownWaiting.map((listed) => entry(listed, true)),
    working: shownWorking.map((listed) => entry(listed, false)),
    others: others.slice(0, room).map((listed) => entry(listed, true)),
  };
}

/** The snapshot without its time: two with the same key show the same thing. */
export function dozoWidgetSnapshotKey(snapshot: DozoWidgetSnapshot): string {
  return JSON.stringify({ ...snapshot, generatedAt: 0 });
}

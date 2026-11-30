import type { DozoQuietHours, DozoQuietRange } from "@rakazo/contracts";
import { DOZO_QUIET_DAYS, dozoQuietDayBit } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";

// Quiet hours on the clock: whether an instant falls in the ranges, where they end, and the ranges
// a change leaves (see dozo-quiet-hours.ts).

const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;
const WEEK_MINUTES = 7 * DAY_MINUTES;
/** How far an end is looked for: a week of touching ranges plus a day, and a clock change. */
const END_SEARCH_MINUTES = 8 * DAY_MINUTES + 120;
/** Zones change their offset on a quarter hour, so one lookup holds for the quarter hour it is in. */
const OFFSET_STEP_MS = 15 * MINUTE_MS;

const offsetFormats = new Map<string, Intl.DateTimeFormat | null>();

/** The zone's wall clock minus UTC at `at`, in milliseconds; an unknown zone counts as UTC. */
function zoneOffset(at: number, timeZone: string): number {
  let format = offsetFormats.get(timeZone);
  if (format === undefined) {
    try {
      format = new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      });
    } catch {
      format = null;
    }
    offsetFormats.set(timeZone, format);
  }
  if (!format) return 0;
  const parts = format.formatToParts(at);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  const wall = Date.UTC(
    value("year"),
    value("month") - 1,
    value("day"),
    value("hour"),
    value("minute"),
  );
  return wall - Math.floor(at / MINUTE_MS) * MINUTE_MS;
}

/**
 * Local weekday (Monday 0) and minute past midnight of instants in one zone, asking the zone once
 * per quarter hour instead of once per instant.
 */
function localClock(timeZone: string) {
  let step = Number.NaN;
  let offset = 0;
  return (at: number) => {
    const current = Math.floor(at / OFFSET_STEP_MS);
    if (current !== step) {
      step = current;
      offset = zoneOffset(current * OFFSET_STEP_MS, timeZone);
    }
    const wall = new Date(at + offset);
    return {
      weekday: (wall.getUTCDay() + 6) % 7,
      minute: wall.getUTCHours() * 60 + wall.getUTCMinutes(),
    };
  };
}

function covered(
  ranges: readonly DozoQuietRange[],
  { weekday, minute }: { weekday: number; minute: number },
): boolean {
  const on = (days: number, day: number) => (days & dozoQuietDayBit(day)) !== 0;
  return ranges.some((range) =>
    range.startMinute < range.endMinute
      ? on(range.days, weekday) && minute >= range.startMinute && minute < range.endMinute
      : // Across midnight: the morning part belongs to the day before.
        (on(range.days, weekday) && minute >= range.startMinute) ||
        (on(range.days, (weekday + 6) % 7) && minute < range.endMinute),
  );
}

/** Whether the ranges together leave no minute of the week outside them, on any day. */
export function dozoQuietHoursCoverWeek(ranges: readonly DozoQuietRange[]): boolean {
  for (let minute = 0; minute < WEEK_MINUTES; minute += 1) {
    const weekday = Math.floor(minute / DAY_MINUTES);
    if (!covered(ranges, { weekday, minute: minute % DAY_MINUTES })) return false;
  }
  return true;
}

/** What a save sets: every range, or new times for the first range only. */
export type DozoQuietHoursChange = readonly DozoQuietRange[] | { hours: DozoQuietHours };

/** The first range with these times, its days and the other ranges kept; one on every day for none. */
export function withFirstHours(
  ranges: readonly DozoQuietRange[],
  hours: DozoQuietHours,
): DozoQuietRange[] {
  const [first, ...rest] = ranges;
  return [
    {
      startMinute: hours.startMinute,
      endMinute: hours.endMinute,
      days: first?.days ?? DOZO_QUIET_DAYS.ALL,
    },
    ...rest,
  ];
}

/**
 * The ranges a change leaves the account with. Refused when they would leave no time at all
 * outside them: routines would never start.
 */
export function dozoQuietRangesAfter(
  current: readonly DozoQuietRange[],
  change: DozoQuietHoursChange,
): DozoQuietRange[] {
  const next = "hours" in change ? withFirstHours(current, change.hours) : [...change];
  if (dozoQuietHoursCoverWeek(next))
    throw new ClientError("BAD_REQUEST", "Quiet hours need some time outside them");
  return next;
}

/** Whether `at` falls in any of the ranges, read on the local day and clock of `timeZone`. */
export function dozoInQuietHours(
  ranges: readonly DozoQuietRange[],
  at: Date,
  timeZone: string,
): boolean {
  return covered(ranges, localClock(timeZone)(at.getTime()));
}

/**
 * The first whole minute after `at` that is outside every range. Walking minutes keeps clock
 * changes right: an end that a spring-forward skips becomes the first minute after the gap.
 */
export function dozoQuietHoursEnd(
  ranges: readonly DozoQuietRange[],
  at: Date,
  timeZone: string,
): Date {
  const clock = localClock(timeZone);
  const first = Math.floor(at.getTime() / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
  for (let step = 0; step < END_SEARCH_MINUTES; step += 1) {
    const candidate = first + step * MINUTE_MS;
    if (!covered(ranges, clock(candidate))) return new Date(candidate);
  }
  // Ranges that cover every minute: wait a day, as a single range that never ended did.
  return new Date(first + DAY_MINUTES * MINUTE_MS);
}

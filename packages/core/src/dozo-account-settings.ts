import type { DozoModelPool, DozoUsageGroup, DozoUsageGrouping } from "@rakazo/contracts";

/** A model can be resting on its own and with its connection. Both must reopen. */
export function dozoRestNote(
  rests: DozoModelPool["rests"],
  now: number,
  locale: string,
  opensAt: (time: string) => string,
) {
  return (credentialId: string | undefined, modelId: string): string | undefined => {
    if (!credentialId || !rests) return undefined;
    let opens = Number.NEGATIVE_INFINITY;
    for (const rest of rests) {
      if (rest.credentialId === credentialId && (rest.modelId === modelId || !rest.modelId))
        opens = Math.max(opens, Date.parse(rest.opensAt));
    }
    if (!(opens > now)) return undefined;
    const sameDay = new Date(opens).toDateString() === new Date(now).toDateString();
    const time = new Intl.DateTimeFormat(locale, {
      ...(sameDay ? {} : { month: "short", day: "numeric" }),
      hour: "numeric",
      minute: "2-digit",
    }).format(opens);
    return opensAt(time);
  };
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

export function dozoUsageDisplay(
  chosen: DozoUsageGrouping,
  canSeePeople: boolean | undefined,
  locale: string,
  labels: { unknown: string; noBot: string; noRoutine: string; deleted: string },
) {
  // Both the rows and the CSV follow the latest scope, including while it is loading.
  const by = chosen === "person" && !canSeePeople ? "model" : chosen;
  const count = new Intl.NumberFormat(locale);
  const usd = new Intl.NumberFormat(locale, { style: "currency", currency: "USD" });
  const number = (value: number | null) => (value == null ? "—" : count.format(value));
  const cost = (value: number | null) =>
    value == null ? "—" : value > 0 && value < 0.01 ? `<${usd.format(0.01)}` : usd.format(value);
  const dayFormat =
    by === "day" &&
    new Intl.DateTimeFormat(locale, {
      timeZone: "UTC",
      weekday: "short",
      month: "short",
      day: "numeric",
    });
  const name = (group: DozoUsageGroup) => {
    // While the days load, the previous grouping may still be visible.
    if (dayFormat && DAY_KEY.test(group.key))
      return dayFormat.format(new Date(`${group.key}T00:00:00Z`));
    if (group.state === "unknown") return labels.unknown;
    if (group.state === "none") return by === "bot" ? labels.noBot : labels.noRoutine;
    return group.name ?? "—";
  };
  const detail = (group: DozoUsageGroup) =>
    group.state === "deleted" ? labels.deleted : group.detail;
  return { by, number, cost, name, detail };
}

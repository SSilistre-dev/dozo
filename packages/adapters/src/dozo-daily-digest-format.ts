import { CARD_TITLE_ESCAPED_CHARACTERS } from "@rakazo/core";

// The words of a digest and its layout as one Markdown message.

export const MAX_LINES = 5;
const ESCAPED = new RegExp(CARD_TITLE_ESCAPED_CHARACTERS, "g");

export const TEXT = {
  en: {
    name: "Daily digest",
    yesterday: "Yesterday",
    waiting: "Waiting for you",
    today: "Today",
    done: (count: number) => `${count} done`,
    failed: (count: number) => `${count} failed`,
    more: (count: number) => `${count} more`,
  },
  tr: {
    name: "Günlük özet",
    yesterday: "Dün",
    waiting: "Sizi bekleyenler",
    today: "Bugün",
    done: (count: number) => `${count} bitti`,
    failed: (count: number) => `${count} başarısız`,
    more: (count: number) => `${count} tane daha`,
  },
};
type Language = keyof typeof TEXT;

export function language(locale: string | null | undefined): Language {
  return locale?.toLowerCase().startsWith("tr") ? "tr" : "en";
}

/** What a digest says; every list holds names only, never message content. */
export interface DozoDigestContent {
  yesterday: Array<{ bot: string; done: number; failed: number }>;
  waiting: Array<{ bot: string; count: number }>;
  today: Array<{ at: Date; bot: string; name: string }>;
}

function escaped(name: string): string {
  return name.replace(/\s+/g, " ").trim().replace(ESCAPED, "\\$&");
}

function capped<T>(items: T[], line: (item: T) => string, more: (count: number) => string) {
  const lines = items.slice(0, MAX_LINES).map((item) => `- ${line(item)}`);
  if (items.length > MAX_LINES) lines.push(`- ${more(items.length - MAX_LINES)}`);
  return lines;
}

/** The digest as one Markdown message, or null on a day with nothing in it. */
export function formatDozoDigest(
  content: DozoDigestContent,
  options: { locale: string | null; timeZone: string },
): string | null {
  const text = TEXT[language(options.locale)];
  const time = new Intl.DateTimeFormat(options.locale ?? "en", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: options.timeZone,
  });
  const sections: string[] = [];
  if (content.yesterday.length)
    sections.push(
      [
        `**${text.yesterday}**`,
        ...capped(
          content.yesterday,
          (row) =>
            `${escaped(row.bot)}: ${[
              row.done ? text.done(row.done) : "",
              row.failed ? text.failed(row.failed) : "",
            ]
              .filter(Boolean)
              .join(", ")}`,
          text.more,
        ),
      ].join("\n"),
    );
  if (content.waiting.length)
    sections.push(
      [
        `**${text.waiting}**`,
        ...capped(content.waiting, (row) => `${escaped(row.bot)}: ${row.count}`, text.more),
      ].join("\n"),
    );
  if (content.today.length)
    sections.push(
      [
        `**${text.today}**`,
        ...capped(
          content.today,
          (row) => `${time.format(row.at)} · ${escaped(row.bot)} · ${escaped(row.name)}`,
          text.more,
        ),
      ].join("\n"),
    );
  return sections.length ? sections.join("\n\n") : null;
}

import { dozoBotColor, dozoCharacterForLook } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import type { DozoWidgetSourceSpace } from "./dozo-widget-snapshot";
import {
  DOZO_WIDGET_LINE_MAX,
  DOZO_WIDGET_MAX_BOTS,
  dozoWidgetSnapshot,
  dozoWidgetSnapshotKey,
} from "./dozo-widget-snapshot";

const NOW = Date.parse("2026-11-29T09:41:00.000Z");
const LABELS = { needsAnswer: "Needs an answer", working: "Working…" };

function bot(
  id: string,
  status: string,
  minutesAgo: number,
  extra: Partial<DozoWidgetSourceSpace["bots"][number]> = {},
) {
  return {
    id,
    name: id[0]?.toUpperCase() + id.slice(1),
    color: "#4f8fd8",
    status,
    preview: `Last line of ${id}`,
    updatedAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
    ...extra,
  };
}

const build = (spaces: DozoWidgetSourceSpace[]) =>
  dozoWidgetSnapshot({ spaces, now: NOW, locale: "en", labels: LABELS });

describe("dozoWidgetSnapshot", () => {
  it("an empty inbox is a quiet snapshot with the labels, the locale and no bot", () => {
    const snapshot = build([{ id: "space-1", bots: [] }]);
    expect(snapshot).toEqual({
      version: 1,
      generatedAt: NOW,
      locale: "en",
      labels: LABELS,
      waitingCount: 0,
      workingCount: 0,
      waiting: [],
      working: [],
      others: [],
    });
  });

  it("bots at work are listed without a line, the newest first, and nothing waits", () => {
    const snapshot = build([
      { id: "space-1", bots: [bot("sora", "running", 5), bot("kumo", "queued", 1)] },
    ]);
    expect(snapshot.waitingCount).toBe(0);
    expect(snapshot.workingCount).toBe(2);
    expect(snapshot.working.map((entry) => entry.botId)).toEqual(["kumo", "sora"]);
    expect(snapshot.working[0]).toEqual({
      botId: "kumo",
      spaceId: "space-1",
      name: "Kumo",
      character: dozoCharacterForLook("kumo", "#4f8fd8"),
      accent: dozoBotColor("kumo", "#4f8fd8"),
      line: "",
      at: NOW - 60_000,
    });
  });

  it("two bots waiting come first, the one waiting longest on top, with the line the list shows", () => {
    const snapshot = build([
      {
        id: "space-1",
        bots: [
          bot("hana", "waiting_input", 3, { preview: "Post message → #team" }),
          bot("sora", "waiting_takeover", 5, { preview: "**Send email** → march@example.com" }),
          bot("taro", "completed", 29, { preview: "Inbox sorted, 4 drafts." }),
          bot("yuki", "running", 2),
        ],
      },
      { id: "space-2", bots: [bot("mochi", "completed", 60 * 24)] },
    ]);
    expect(snapshot.waitingCount).toBe(2);
    expect(snapshot.waiting.map((entry) => [entry.botId, entry.line])).toEqual([
      ["sora", "Send email → march@example.com"],
      ["hana", "Post message → #team"],
    ]);
    expect(snapshot.working.map((entry) => entry.botId)).toEqual(["yuki"]);
    expect(snapshot.others.map((entry) => [entry.botId, entry.spaceId, entry.line])).toEqual([
      ["taro", "space-1", "Inbox sorted, 4 drafts."],
      ["mochi", "space-2", "Last line of mochi"],
    ]);
  });

  it("lists at most six bots, waiting before working before the rest, and still counts them all", () => {
    const waiting = Array.from({ length: 4 }, (_, i) => bot(`w${i}`, "waiting_input", 10 - i));
    const working = Array.from({ length: 3 }, (_, i) => bot(`k${i}`, "running", i));
    const rest = Array.from({ length: 3 }, (_, i) => bot(`r${i}`, "completed", 20 + i));
    const snapshot = build([{ id: "space-1", bots: [...rest, ...working, ...waiting] }]);
    expect(DOZO_WIDGET_MAX_BOTS).toBe(6);
    expect(snapshot.waiting).toHaveLength(4);
    expect(snapshot.working.map((entry) => entry.botId)).toEqual(["k0", "k1"]);
    expect(snapshot.others).toEqual([]);
    expect(snapshot.waitingCount).toBe(4);
    expect(snapshot.workingCount).toBe(3);
  });

  it("cuts a long line to its limit with an ellipsis, without splitting a character", () => {
    const long = `${"word ".repeat(30)}😀😀😀`;
    const snapshot = build([
      { id: "space-1", bots: [bot("sora", "waiting_input", 1, { preview: long })] },
    ]);
    const line = snapshot.waiting[0]?.line ?? "";
    expect(Array.from(line)).toHaveLength(DOZO_WIDGET_LINE_MAX);
    expect(line.endsWith("…")).toBe(true);
    expect(line).not.toMatch(/\s…$/);
    expect(line).not.toMatch(/[\uD800-\uDBFF]…$/);
  });

  it("leaves out archived and snoozed bots, and a bot without a time has none", () => {
    const snapshot = build([
      {
        id: "space-1",
        bots: [
          bot("sora", "waiting_input", 1, { archivedAt: "2026-11-01T00:00:00.000Z" }),
          bot("kumo", "running", 1, { snoozedUntil: "2026-11-30T00:00:00.000Z" }),
          bot("hana", "completed", 0, { updatedAt: undefined, preview: "" }),
        ],
      },
    ]);
    expect(snapshot.waiting).toEqual([]);
    expect(snapshot.working).toEqual([]);
    expect(snapshot.others).toEqual([
      expect.objectContaining({ botId: "hana", line: "", at: null }),
    ]);
  });

  it("a bot's own space id wins over the list it sits in, and a white bot has no accent", () => {
    const snapshot = build([
      {
        id: "space-1",
        bots: [bot("sora", "completed", 1, { spaceId: "space-9", color: "#ffffff" })],
      },
    ]);
    expect(snapshot.others[0]?.spaceId).toBe("space-9");
    expect(snapshot.others[0]?.accent).toBeNull();
  });
});

describe("dozoWidgetSnapshotKey", () => {
  it("is the same for the same content written at another time, and differs when content does", () => {
    const spaces = [{ id: "space-1", bots: [bot("sora", "running", 1)] }];
    const first = dozoWidgetSnapshot({ spaces, now: NOW, locale: "en", labels: LABELS });
    const later = dozoWidgetSnapshot({ spaces, now: NOW + 5_000, locale: "en", labels: LABELS });
    expect(dozoWidgetSnapshotKey(later)).toBe(dozoWidgetSnapshotKey(first));
    const turkish = dozoWidgetSnapshot({ spaces, now: NOW, locale: "tr", labels: LABELS });
    expect(dozoWidgetSnapshotKey(turkish)).not.toBe(dozoWidgetSnapshotKey(first));
  });
});

import { describe, expect, it } from "vitest";
import {
  dozoBotTrustSettings,
  dozoDailyDigestSettings,
  dozoQuietHoursDisplay,
} from "./dozo-preferences.js";

const idle = { pending: false, input: undefined };

describe("daily digest choices", () => {
  const shared = {
    id: "shared",
    name: "Shared",
    canEdit: false,
    conversationMode: "shared",
  } as const;
  const personal = {
    id: "private",
    name: "Personal",
    canEdit: false,
    conversationMode: "private",
  } as const;
  const saved = { botId: "old", botName: "Previous", minute: null };

  it("starts with a permitted bot, never the saved bot added for display", () => {
    const row = dozoDailyDigestSettings(saved, [shared, personal], idle, "en-GB");
    expect(row?.enable).toEqual({ botId: "private", minute: 480 });
    expect(row?.botOptions).toEqual([
      { id: "old", name: "Previous" },
      { id: "private", name: "Personal" },
    ]);
    expect(row?.digest?.minute).toBeNull();
    expect(row?.minute).toBe(480);
    expect(dozoDailyDigestSettings(saved, [shared], idle, "en-GB")?.enable).toBeNull();
    expect(dozoDailyDigestSettings(null, [shared], idle, "en-GB")).toBeNull();
  });

  it("keeps an off-hour minute in order only during the save, including midnight", () => {
    const input = { botId: "old", minute: 15 };
    const row = dozoDailyDigestSettings(saved, undefined, { pending: true, input }, "en-GB");
    expect(row?.minutes.slice(0, 3)).toEqual([0, 15, 60]);
    expect(row?.botOptions).toEqual([{ id: "old", name: "Previous" }]);
    const restored = dozoDailyDigestSettings(
      { ...saved, minute: 0 },
      [],
      { pending: false, input },
      "en-GB",
    );
    expect(restored?.minutes).toHaveLength(24);
    expect(restored?.minute).toBe(0);
    expect(restored?.label(0)).toBe("0:00");
  });

  it("keeps the listed bot name during enable and hides the last saved bot during disable", () => {
    const input = { botId: "private", minute: 480 };
    const row = dozoDailyDigestSettings(undefined, [personal], { pending: true, input }, "en-US");
    expect(row?.botOptions).toEqual([{ id: "private", name: "Personal" }]);
    expect(dozoDailyDigestSettings(saved, [], { pending: true, input: null }, "en-US")).toBeNull();
  });
});

it("keeps each quiet edge's own extra minute and rules out the opposite edge", () => {
  const display = dozoQuietHoursDisplay("en-GB", { ALL: "All", WEEKDAYS: "Work", WEEKEND: "Rest" });
  const range = { startMinute: 1395, endMinute: 60, days: 5 };
  expect(display.span(range)).toBe("23:15 – 1:00");
  expect(display.daysLabel(5)).toBe("Mon, Wed");
  expect(display.daysLabel(96)).toBe("Rest");
  const start = display.edgeOptions(range, "startMinute");
  expect(start.at(-1)).toEqual({ value: "1395", label: "23:15", disabled: false });
  expect(start.filter((option) => option.disabled).map((option) => option.value)).toEqual(["60"]);
  const end = display.edgeOptions({ ...range, startMinute: 0 }, "endMinute");
  expect(end).toHaveLength(24);
  expect(end[0]?.disabled).toBe(true);
});

it("lets an owner remove suspended trust without offering it again during the save", () => {
  const labels = { default: "Normal", always_ask: "Ask", trusted: "Allow" };
  const current = { level: "trusted", canChange: true, canTrust: false } as const;
  const trust = dozoBotTrustSettings(current, idle, labels);
  expect(trust?.options.map((option) => option.value)).toEqual([
    "default",
    "always_ask",
    "trusted",
  ]);
  expect(trust?.actsWithoutAsking).toBe(false);
  const save = { pending: true, input: "always_ask" } as const;
  const pending = dozoBotTrustSettings(current, save, labels);
  expect(pending?.options.map((option) => option.value)).toEqual(["default", "always_ask"]);
  expect(pending?.label).toBe("Ask");
  const prior = dozoBotTrustSettings(
    { level: "trusted", canChange: false },
    { ...save, pending: false },
    labels,
  );
  expect(prior?.canChange).toBe(false);
  expect(prior?.actsWithoutAsking).toBe(true);
});

import type { DozoUsageGroup } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { dozoRestNote, dozoUsageDisplay } from "./dozo-account-settings.js";

describe("model rest notes", () => {
  const now = new Date(2028, 3, 6, 21).getTime();
  const model = {
    credentialId: "a",
    modelId: "m",
    opensAt: new Date(2028, 3, 6, 22, 5).toISOString(),
  };
  const connection = { ...model, modelId: "", opensAt: new Date(2028, 3, 7, 0, 10).toISOString() };
  const label = (time: string) => `[${time}]`;

  it("uses the later of a model rest and a connection rest in local time", () => {
    const note = dozoRestNote([connection, model], now, "en-US", label);
    expect(note("a", "m")).toBe("[Apr 7, 12:10 AM]");
    expect(note("a", "other")).toBe(note("a", "m"));
    const earlierConnection = {
      ...model,
      modelId: "",
      opensAt: new Date(now + 60_000).toISOString(),
    };
    expect(dozoRestNote([model, earlierConnection], now, "tr-TR", label)("a", "m")).toBe("[22:05]");
  });

  it("ignores other credentials and models, missing reads and the exact expiry instant", () => {
    const note = dozoRestNote([model], now, "en-US", label);
    expect(note("b", "m")).toBeUndefined();
    expect(note("a", "other")).toBeUndefined();
    expect(note(undefined, "m")).toBeUndefined();
    expect(dozoRestNote(undefined, now, "en-US", label)("a", "m")).toBeUndefined();
    expect(
      dozoRestNote([model], Date.parse(model.opensAt), "en-US", label)("a", "m"),
    ).toBeUndefined();
  });
});

describe("usage display", () => {
  const labels = { unknown: "?", noBot: "∅b", noRoutine: "∅r", deleted: "×" };
  const group: DozoUsageGroup = {
    key: "id",
    name: "A",
    detail: "B",
    state: "live",
    modelCalls: 2,
    inputTokens: 12,
    outputTokens: 1,
    totalTokens: 13,
    costUsd: 0.001,
  };

  it("uses the person grouping for rows and CSV only with an explicit scope", () => {
    expect(dozoUsageDisplay("person", undefined, "en-US", labels).by).toBe("model");
    expect(dozoUsageDisplay("person", false, "en-US", labels).by).toBe("model");
    expect(dozoUsageDisplay("person", true, "en-US", labels).by).toBe("person");
    expect(dozoUsageDisplay("bot", false, "en-US", labels).by).toBe("bot");
  });

  it("distinguishes missing values and sub-cent spend from zero", () => {
    const { number, cost } = dozoUsageDisplay("model", false, "en-US", labels);
    expect(number(null)).toBe("—");
    expect(number(1234)).toBe("1,234");
    expect(cost(null)).toBe("—");
    expect(cost(0)).toBe("$0.00");
    expect(cost(group.costUsd)).toBe("<$0.01");
    expect(cost(0.01)).toBe("$0.01");
    expect(cost(12.34)).toBe("$12.34");
  });

  it("renders UTC day keys without treating pending rows or other groupings as days", () => {
    const day = dozoUsageDisplay("day", false, "en-US", labels);
    const dated = { ...group, key: "2028-04-06" };
    expect(day.name(dated)).toBe("Thu, Apr 6");
    expect(day.name(group)).toBe(group.name);
    expect(dozoUsageDisplay("model", false, "en-US", labels).name(dated)).toBe(group.name);
  });

  it("distinguishes missing, deleted and unassigned groups without losing live details", () => {
    const { name, detail } = dozoUsageDisplay("bot", false, "en-US", labels);
    const none = { ...group, state: "none" as const };
    expect(name(none)).toBe(labels.noBot);
    expect(dozoUsageDisplay("routine", false, "en-US", labels).name(none)).toBe(labels.noRoutine);
    expect(name({ ...group, state: "unknown" })).toBe(labels.unknown);
    expect(name({ ...group, name: null })).toBe("—");
    expect(detail(group)).toBe(group.detail);
    expect(detail({ ...group, state: "deleted" })).toBe(labels.deleted);
  });
});

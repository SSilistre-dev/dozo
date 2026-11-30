import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ picked: vi.fn(), applied: vi.fn() }));
vi.mock("@rakazo/adapters", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rakazo/adapters")>()),
  modelPicked: fake.picked,
}));
vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rakazo/db")>()),
  appliedModelRole: fake.applied,
}));

import { botModelPicked, mainModelPicked } from "./dozo-model-picked.js";

const prisma = { marker: "prisma" } as never;
const deps = {
  prisma,
  jobs: { enqueue: vi.fn() },
  events: { publishSpaceChange: vi.fn() },
} as never;
const actor = { userId: "ada", spaceId: "space-1" };

beforeEach(() => {
  fake.picked.mockReset().mockResolvedValue(undefined);
  fake.applied
    .mockReset()
    .mockResolvedValue({ primary: { provider: "p", modelId: "old" }, backups: [] });
});

describe("botModelPicked", () => {
  const bot = { id: "bot-1", modelProvider: "p", modelId: "old" };

  it("ends the rests of a model picked for the bot in place of another, and passes the bot on", async () => {
    expect(await botModelPicked(deps, actor, { modelProvider: "p", modelId: "new" }, bot)).toBe(
      bot,
    );
    expect(fake.picked).toHaveBeenCalledWith(
      prisma,
      "ada",
      { provider: "p", modelId: "new" },
      deps,
    );
  });

  it("ends nothing for a save that keeps the bot's model or names none", async () => {
    await botModelPicked(deps, actor, { modelProvider: "p", modelId: "old" }, bot);
    await botModelPicked(deps, actor, {}, bot);
    await botModelPicked(deps, actor, { modelProvider: null, modelId: null }, bot);
    expect(fake.picked).not.toHaveBeenCalled();
  });
});

describe("mainModelPicked", () => {
  const saved = { primary: { provider: "p", modelId: "new" }, backups: [] };

  it("ends the rests of a main model saved in place of another, only once the save went through", async () => {
    const after = await mainModelPicked(
      deps,
      actor,
      "main",
      { provider: "p", modelId: "new" },
      "space",
    );
    expect(fake.applied).toHaveBeenCalledWith(prisma, actor, "main", "space");
    // Read before the save; nothing ends until the saved settings pass through.
    expect(fake.picked).not.toHaveBeenCalled();
    expect(await after(saved)).toBe(saved);
    expect(fake.picked).toHaveBeenCalledWith(
      prisma,
      "ada",
      { provider: "p", modelId: "new" },
      deps,
    );
  });

  it("ends them too when there was no main model of the person's", async () => {
    fake.applied.mockResolvedValue({ primary: null, backups: [] });
    await (await mainModelPicked(deps, actor, "main", { provider: "p", modelId: "old" }))(saved);
    expect(fake.picked).toHaveBeenCalled();
  });

  it("ends nothing for the same model, another purpose, or a save without a main model", async () => {
    for (const [role, primary] of [
      ["main", { provider: "p", modelId: "old", thinkingLevel: "high" as const }],
      ["approval", { provider: "p", modelId: "new" }],
      ["main", undefined],
      ["main", null],
    ] as const) {
      expect(await (await mainModelPicked(deps, actor, role, primary))(saved)).toBe(saved);
    }
    expect(fake.picked).not.toHaveBeenCalled();
  });
});

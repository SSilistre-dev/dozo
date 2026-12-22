import { createRouterClient } from "@orpc/server";
import { ClientError } from "@rakazo/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dozoNotifyLevelRoutes } from "./dozo-notify-levels.js";
import type { RouterDeps } from "./router.js";
import { createRouterContext } from "./routes/context.js";

const getBot = vi.fn();
const publishRosterChange = vi.fn(async () => undefined);
/** One bot's narrowing and one phone's level, as the two fork tables would hold them. */
const stored = { needed: false, level: null as string | null };
const prisma = {
  $queryRaw: vi.fn(async (strings: TemplateStringsArray) =>
    strings.join("?").includes("dozo_bot_notify_needed")
      ? stored.needed
        ? [{ "?column?": 1 }]
        : []
      : stored.level
        ? [{ level: stored.level }]
        : [],
  ),
  $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join("?");
    if (sql.includes("dozo_bot_notify_needed")) stored.needed = sql.includes("INSERT");
    else stored.level = sql.includes("INSERT") ? String(values.at(-1)) : null;
    return 1;
  }),
  space: { findUnique: async () => null },
};

function client(userId: string) {
  const ctx = createRouterContext({
    prisma,
    events: { notify: () => undefined, publishSpaceChange: () => undefined, publishRosterChange },
    env: {},
  } as unknown as RouterDeps);
  return createRouterClient(dozoNotifyLevelRoutes({ ...ctx, repos: { ...ctx.repos, getBot } }), {
    context: {
      actor: { userId, spaceId: "space-1", email: "a@example.test", isDeploymentOwner: false },
    },
  }).dozoNotifyLevels;
}

describe("notify levels", () => {
  beforeEach(() => {
    stored.needed = false;
    stored.level = null;
    publishRosterChange.mockClear();
    getBot.mockReset().mockResolvedValue({ id: "bot-1", userId: "ada" });
  });

  it("narrows a bot for its Space and tells the Space's devices", async () => {
    expect(await client("ada").bot.get({ botId: "bot-1" })).toEqual({ neededOnly: false });
    expect(await client("eve").bot.set({ botId: "bot-1", neededOnly: true })).toEqual({
      neededOnly: true,
    });
    expect(await client("ada").bot.get({ botId: "bot-1" })).toEqual({ neededOnly: true });
    expect(publishRosterChange).toHaveBeenCalledWith({ spaceIds: ["space-1"] });
  });

  it("refuses someone who may chat with the bot but not edit it, while its owner still sets it", async () => {
    getBot.mockResolvedValue({ id: "bot-1", userId: "ada", spaceRole: "user" });
    await expect(client("eve").bot.set({ botId: "bot-1", neededOnly: true })).rejects.toMatchObject(
      { code: "FORBIDDEN" },
    );
    expect(stored.needed).toBe(false);
    expect(publishRosterChange).not.toHaveBeenCalled();
    await client("ada").bot.set({ botId: "bot-1", neededOnly: true });
    expect(stored.needed).toBe(true);
  });

  it("refuses a bot the caller cannot open, and changes nothing", async () => {
    getBot.mockRejectedValue(new ClientError("NOT_FOUND", "Bot not found"));
    await expect(client("eve").bot.set({ botId: "bot-1", neededOnly: true })).rejects.toThrow();
    expect(stored.needed).toBe(false);
    expect(publishRosterChange).not.toHaveBeenCalled();
  });

  it("keeps a phone's level by its token, everything until one is set", async () => {
    const token = "ExponentPushToken[phone]";
    expect(await client("ada").device.get({ token })).toEqual({ level: "all" });
    expect(await client("ada").device.set({ token, level: "off" })).toEqual({ level: "off" });
    expect(await client("ada").device.get({ token })).toEqual({ level: "off" });
    await client("ada").device.set({ token, level: "all" });
    expect(await client("ada").device.get({ token })).toEqual({ level: "all" });
  });
});

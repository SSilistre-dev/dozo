import { createRouterClient } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dozoBotTrustRoutes } from "./dozo-bot-trust.js";
import type { RouterDeps } from "./router.js";
import { createRouterContext } from "./routes/context.js";

const OWNER = "ada";
const publishRosterChange = vi.fn(async () => undefined);
/** The bot's dozo_bot_trust row, as the table would hold it. */
const stored = { row: null as { level: string; setBy: string } | null };
const policy = { allowNeverAsk: true };
const prisma = {
  $queryRaw: vi.fn(async () => (stored.row ? [{ ...stored.row, ownerId: OWNER }] : [])),
  $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    stored.row = strings.join("?").includes("INSERT")
      ? { setBy: String(values[2]), level: String(values[3]) }
      : null;
    return 1;
  }),
  space: {
    findUnique: async () => null,
    findUniqueOrThrow: async () => ({ organization: policy }),
  },
};

function client(userId: string) {
  const ctx = createRouterContext({
    prisma,
    events: { notify: () => undefined, publishSpaceChange: () => undefined, publishRosterChange },
    env: {},
  } as unknown as RouterDeps);
  const getBot = (async () => ({
    id: "bot-1",
    userId: OWNER,
  })) as unknown as typeof ctx.repos.getBot;
  return createRouterClient(dozoBotTrustRoutes({ ...ctx, repos: { ...ctx.repos, getBot } }), {
    context: {
      actor: { userId, spaceId: "space-1", email: "a@example.test", isDeploymentOwner: false },
    },
  }).dozoBotTrust;
}

describe("bot trust", () => {
  beforeEach(() => {
    stored.row = null;
    policy.allowNeverAsk = true;
    publishRosterChange.mockClear();
  });

  it("lets the owner trust the bot for their own runs only, and tells the Space", async () => {
    expect(await client(OWNER).get({ botId: "bot-1" })).toEqual({
      level: "default",
      canChange: true,
      canTrust: true,
    });
    expect(await client(OWNER).set({ botId: "bot-1", level: "trusted" })).toEqual({
      level: "trusted",
      canChange: true,
      canTrust: true,
    });
    expect(await client(OWNER).get({ botId: "bot-1" })).toEqual({
      level: "trusted",
      canChange: true,
      canTrust: true,
    });
    expect(await client("eve").get({ botId: "bot-1" })).toEqual({
      level: "default",
      canChange: false,
      canTrust: true,
    });
    expect(publishRosterChange).toHaveBeenCalledWith({ spaceIds: ["space-1"] });
    await client(OWNER).set({ botId: "bot-1", level: "default" });
    expect(stored.row).toBeNull();
  });

  it("refuses trust while the organization has Never ask off, and lets it be taken away", async () => {
    await client(OWNER).set({ botId: "bot-1", level: "trusted" });
    policy.allowNeverAsk = false;
    expect(await client(OWNER).get({ botId: "bot-1" })).toMatchObject({ canTrust: false });
    await client(OWNER).set({ botId: "bot-1", level: "default" });
    expect(stored.row).toBeNull();
    await expect(client(OWNER).set({ botId: "bot-1", level: "trusted" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(stored.row).toBeNull();
  });

  it("refuses anyone but the owner, and changes nothing", async () => {
    await client(OWNER).set({ botId: "bot-1", level: "always_ask" });
    publishRosterChange.mockClear();
    await expect(client("eve").set({ botId: "bot-1", level: "default" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(stored.row).toEqual({ setBy: OWNER, level: "always_ask" });
    expect(await client("eve").get({ botId: "bot-1" })).toEqual({
      level: "always_ask",
      canChange: false,
      canTrust: true,
    });
    expect(publishRosterChange).not.toHaveBeenCalled();
  });
});

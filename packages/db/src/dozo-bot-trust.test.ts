import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "./database/client.js";
import { writeDozoBotTrust } from "./dozo-bot-trust.js";

// The policy on a save; dozo-bot-trust.postgres.test.ts runs the SQL against a database.

const key = { botId: "bot-1", spaceId: "space-1", userId: "user-1" };

function fakeDb(allowNeverAsk: boolean) {
  const save = vi.fn(async (_strings: TemplateStringsArray, ..._values: unknown[]) => 1);
  const space = { findUniqueOrThrow: async () => ({ organization: { allowNeverAsk } }) };
  return { db: { space, $executeRaw: save } as unknown as PrismaClient, save };
}

describe("writeDozoBotTrust", () => {
  it("refuses trust while the organization has Never ask off, and still takes it away", async () => {
    const { db, save } = fakeDb(false);
    await expect(writeDozoBotTrust(db, key, "trusted")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(save).not.toHaveBeenCalled();
    await writeDozoBotTrust(db, key, "always_ask");
    await writeDozoBotTrust(db, key, "default");
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("saves trust where the organization allows Never ask", async () => {
    const { db, save } = fakeDb(true);
    await writeDozoBotTrust(db, key, "trusted");
    expect(save.mock.calls[0]!.slice(1)).toEqual(["bot-1", "space-1", "user-1", "trusted"]);
  });
});

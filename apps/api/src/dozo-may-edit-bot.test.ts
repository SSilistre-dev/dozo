import type { Actor } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { dozoMayEditBot } from "./dozo-may-edit-bot.js";

const actor = { userId: "me", spaceId: "space-1" } as Actor;
const db = (bot: () => object | null, member: { role: string } | null = null) =>
  ({
    bot: { findFirst: async () => bot() },
    spaceMember: { findUnique: async () => ({ role: "member" }) },
    botMember: { findFirst: async () => member },
  }) as unknown as Parameters<typeof dozoMayEditBot>[0];
const shared = (extra: object = {}) => ({
  id: "bot-1",
  userId: "someone",
  conversationMode: "shared",
  access: "selected",
  spaceRole: "editor",
  ...extra,
});

describe("whether the apps offer changes to a bot", () => {
  it("says yes to its owner and to an editor", async () => {
    const own = db(() => shared({ userId: "me" }));
    expect(await dozoMayEditBot(own, actor, "bot-1")).toBe(true);
    const editor = db(() => shared(), { role: "editor" });
    expect(await dozoMayEditBot(editor, actor, "bot-1")).toBe(true);
  });

  it("says no to a member who may only use it, to one it is not shared with, and for no bot", async () => {
    const user = db(() => shared(), { role: "user" });
    expect(await dozoMayEditBot(user, actor, "bot-1")).toBe(false);
    expect(
      await dozoMayEditBot(
        db(() => shared()),
        actor,
        "bot-1",
      ),
    ).toBe(false);
    expect(
      await dozoMayEditBot(
        db(() => null),
        actor,
        "bot-1",
      ),
    ).toBe(false);
  });

  it("does not take a failed read for a no", async () => {
    const down = db(() => {
      throw new Error("database is down");
    });
    await expect(dozoMayEditBot(down, actor, "bot-1")).rejects.toThrow("database is down");
  });
});

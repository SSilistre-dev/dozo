import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { dozoLoadGroupContext } from "./dozo-group-leader.js";
import { GROUP_LEADER_GUIDANCE } from "./dozo-group-leader.prompt.js";

const ada = { id: "bot-a", name: "Ada" };
const bob = { id: "bot-b", name: "Bob" };
const team = { name: "Team", members: [{ bot: ada }, { bot: bob }] };

function fakePrisma(group: boolean, leader: string | null) {
  return {
    chatGroup: { findUnique: async () => (group ? team : null) },
    $queryRaw: async () => (leader ? [{ botId: leader }] : []),
  } as unknown as PrismaClient;
}

describe("a group's context for its leader", () => {
  it("tells only the leader that messages naming no one come to it", async () => {
    const led = await dozoLoadGroupContext(fakePrisma(true, "bot-a"), "group-1", ada);
    expect(led?.endsWith(`\n${GROUP_LEADER_GUIDANCE}`)).toBe(true);
    const other = await dozoLoadGroupContext(fakePrisma(true, "bot-a"), "group-1", bob);
    expect(other).toBeTruthy();
    expect(other).not.toContain(GROUP_LEADER_GUIDANCE);
  });

  it("has no context for a group that is gone", async () => {
    expect(await dozoLoadGroupContext(fakePrisma(false, "bot-a"), "group-1", ada)).toBeUndefined();
  });
});

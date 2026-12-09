import { describe, expect, it } from "vitest";
import { leaderTarget } from "./dozo-group-leader.js";

describe("a group leader's share of a group send", () => {
  const members = ["bot-a", "bot-b", "bot-c"];

  it("gives a message that names nobody to the leader alone", () => {
    expect(leaderTarget("bot-b", members, true)).toBe("bot-b");
  });

  it("leaves the send as it was when the leader is not among the members it reaches", () => {
    expect(leaderTarget("bot-gone", members, true)).toBeUndefined();
    expect(leaderTarget(null, members, true)).toBeUndefined();
  });

  it("leaves a message that names a member, or replies to one, to its own routing", () => {
    expect(leaderTarget("bot-b", ["bot-a"], false)).toBeUndefined();
  });
});

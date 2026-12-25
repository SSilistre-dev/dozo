import { ClientError } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { dozoCreateBot } from "./dozo-bot-create.js";

const actor = { userId: "u", spaceId: "s", email: "u@example.test", isDeploymentOwner: false };
const input = { name: "Chef", description: "", instructions: "", notifyOnFinish: false };
const unique = Object.assign(new Error("taken"), { code: "P2002" });
const failing = (error: Error) => ({
  createBot: async () => {
    throw error;
  },
});

describe("creating a bot with the client's id", () => {
  it("turns only a taken id into a conflict", async () => {
    await expect(dozoCreateBot(failing(unique), actor, { ...input, id: "b" })).rejects.toEqual(
      new ClientError("CONFLICT", "This id is already taken."),
    );
    // Without a chosen id, or for another failure, the error is not the caller's to fix.
    await expect(dozoCreateBot(failing(unique), actor, input)).rejects.toBe(unique);
    const other = new Error("down");
    await expect(dozoCreateBot(failing(other), actor, { ...input, id: "b" })).rejects.toBe(other);
  });
});

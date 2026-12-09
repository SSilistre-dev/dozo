import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { dozoUnanswered } from "./dozo-unanswered.js";

const waitingCard = {
  id: "m1",
  blocks: [
    {
      kind: "ask",
      text: "Send this?",
      approvalEffectId: "e1",
      actions: [
        { id: "allow", label: "Allow once" },
        { id: "deny", label: "Deny" },
      ],
    },
  ],
};
const answeredCard = { ...waitingCard, blocks: [{ ...waitingCard.blocks[0], status: "answered" }] };

/** A database whose run waits or not, holding the card as given. */
const prisma = (waiting: boolean, message: object | null) =>
  ({
    run: { count: async () => (waiting ? 1 : 0) },
    message: { findFirst: async () => message },
  }) as unknown as PrismaClient;

const card = { runId: "r1", messageId: "m1" };

describe("why a card took no answer", () => {
  it("says the answer was refused while the card still waits", async () => {
    const error = await dozoUnanswered(prisma(true, waitingCard), "s1", "t1", card);
    expect(error).toMatchObject({ code: "FORBIDDEN" });
  });

  it("says the card no longer waits once answered, its run moved on, or it is gone", async () => {
    for (const db of [prisma(true, answeredCard), prisma(false, waitingCard), prisma(true, null)])
      expect(await dozoUnanswered(db, "s1", "t1", card)).toMatchObject({ code: "CONFLICT" });
  });
});

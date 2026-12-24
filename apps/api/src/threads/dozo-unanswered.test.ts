import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { dozoUnanswered } from "./dozo-unanswered.js";

const approval = (status?: string, extra: object = {}) => ({
  id: "m1",
  blocks: [
    {
      kind: "ask",
      text: "Send this?",
      approvalEffectId: "e1",
      actions: [
        { id: "allow", label: "Allow once" },
        { id: "always", label: "Always allow" },
        { id: "deny", label: "Deny" },
      ],
      ...(status ? { status } : {}),
      ...extra,
    },
  ],
});
/** A card reviewing an outgoing message, as the schema keeps it. */
const draft = approval(undefined, {
  outgoingDraft: {
    source: "chat",
    values: { kind: "message", to: "#general", body: "Hi" },
    keys: { to: "to", body: "body" },
  },
});
const secret = { id: "m1", blocks: [{ kind: "ask", text: "Your key?", input: "secret" }] };

/** A database whose run waits or not, holding the card as given. */
const prisma = (waiting: boolean, message: object | null) =>
  ({
    run: { count: async () => (waiting ? 1 : 0) },
    message: { findFirst: async () => message },
  }) as unknown as PrismaClient;

const answer = (input: object) => ({ runId: "r1", messageId: "m1", answer: "allow", ...input });
const code = async (db: PrismaClient, input: object = {}) =>
  ((await dozoUnanswered(db, "s1", "t1", answer(input))) as { code?: string }).code;

describe("why a card took no answer", () => {
  it("calls an answer that does not fit the card a bad request, waiting or not", async () => {
    expect(await code(prisma(true, approval()), { answer: "maybe" })).toBe("BAD_REQUEST");
    expect(await code(prisma(false, approval("answered")), { answer: "maybe" })).toBe(
      "BAD_REQUEST",
    );
    expect(await code(prisma(true, approval()), { answer: "", dismiss: true })).toBe("BAD_REQUEST");
    expect(await code(prisma(true, approval()), { username: "ada" })).toBe("BAD_REQUEST");
    expect(await code(prisma(true, secret), { answer: "k", remember: false })).toBe("BAD_REQUEST");
    const login = {
      id: "m1",
      blocks: [{ ...secret.blocks[0], credential: { auth: { type: "login" } } }],
    };
    expect(await code(prisma(true, login), { answer: "", username: "ada" })).not.toBe(
      "BAD_REQUEST",
    );
    expect(await code(prisma(true, draft), { answer: "{not json" })).toBe("BAD_REQUEST");
    expect(await code(prisma(true, draft), { answer: { selectedIds: ["a"] } })).toBe(
      "BAD_REQUEST",
    );
  });

  it("says a fitting answer was refused while the card still waits", async () => {
    expect(await code(prisma(true, approval()), { answer: "always" })).toBe("FORBIDDEN");
    expect(await code(prisma(true, draft), { answer: '{"values":{}}' })).toBe("FORBIDDEN");
    expect(await code(prisma(true, secret), { answer: "", dismiss: true })).toBe("FORBIDDEN");
  });

  it("says the card no longer waits once answered, its run moved on, or it is gone", async () => {
    for (const db of [
      prisma(true, approval("answered")),
      prisma(false, approval()),
      prisma(true, null),
      prisma(true, { id: "m1", blocks: [{ kind: "text", text: "hi" }] }),
    ])
      expect(await code(db)).toBe("CONFLICT");
  });
});

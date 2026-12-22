import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "./database/client.js";
import {
  clearDozoChatAllows,
  dozoChatAllowSaver,
  listDozoChatAllows,
  saveDozoChatAllow,
} from "./dozo-chat-allows.js";

// The SQL of Allow in this chat; dozo-chat-allow-answer.postgres.test.ts runs it against a database.

function fakeDb(rows: unknown[] = [], allowPermanentApprovals = true) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const record = (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ sql: strings.join("?").replace(/\s+/g, " ").trim(), values });
    return Promise.resolve(rows);
  };
  const space = {
    findUniqueOrThrow: async () => ({ organization: { allowPermanentApprovals } }),
  };
  const db = { space, $queryRaw: vi.fn(record), $executeRaw: vi.fn(record) };
  return { db: db as unknown as Prisma.TransactionClient, calls };
}

const chat = { threadId: "thread-1", userId: "user-1", spaceId: "space-1" };

describe("Allow in this chat, stored", () => {
  it("saves a target once for the member in the chat", async () => {
    const { db, calls } = fakeDb();
    await saveDozoChatAllow(db, chat, { matchKind: "site", matchValue: "example.com" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toContain("INSERT INTO dozo_chat_allows");
    expect(calls[0]!.sql).toContain("ON CONFLICT DO NOTHING");
    expect(calls[0]!.values).toEqual(["thread-1", "user-1", "space-1", "site", "example.com"]);
  });

  it("saves nothing while the organization has permanent approvals off", async () => {
    const { db, calls } = fakeDb([], false);
    await expect(
      saveDozoChatAllow(db, chat, { matchKind: "tool", matchValue: "send_email" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(calls).toEqual([]);
  });

  it("saves elsewhere than upstream only for an Allow in this chat answer", async () => {
    const { db, calls } = fakeDb();
    const input = { threadId: "thread-1", spaceId: "space-1" };
    expect(dozoChatAllowSaver(db, { ...input, answer: "always" }, "user-1")).toBeUndefined();
    const save = dozoChatAllowSaver(db, { ...input, answer: "allow_chat" }, "user-1")!;
    await save({ matchKind: "tool", matchValue: "send_email" });
    expect(calls[0]!.values).toEqual(["thread-1", "user-1", "space-1", "tool", "send_email"]);
  });

  it("reads the member's targets in that chat only", async () => {
    const rows = [{ matchKind: "tool", matchValue: "delete_email" }];
    const { db, calls } = fakeDb(rows);
    expect(await listDozoChatAllows(db, { threadId: "thread-1", userId: "user-1" })).toEqual(rows);
    expect(calls[0]!.sql).toContain('WHERE "threadId" = ? AND "userId" = ?');
    expect(calls[0]!.values).toEqual(["thread-1", "user-1"]);
  });

  it("clears every member's targets in the chat", async () => {
    const { db, calls } = fakeDb();
    await clearDozoChatAllows(db, "thread-1");
    expect(calls).toEqual([
      { sql: 'DELETE FROM dozo_chat_allows WHERE "threadId" = ?', values: ["thread-1"] },
    ]);
  });
});

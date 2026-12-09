import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "./database/client.js";
import { readDozoGroupLeader, writeDozoGroupLeader } from "./dozo-group-leaders.js";

// The SQL of a group's leader; dozo-group-leaders.postgres.test.ts runs it against a database.

function fakeDb(rows: unknown[] = []) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const record = (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ sql: strings.join("?").replace(/\s+/g, " ").trim(), values });
    return Promise.resolve(rows);
  };
  const db = { $queryRaw: vi.fn(record), $executeRaw: vi.fn(record) };
  return { db: db as unknown as Prisma.TransactionClient, calls };
}

describe("a group's leader, stored", () => {
  it("reads the leader, or null when the group has none", async () => {
    const { db, calls } = fakeDb([{ botId: "bot-1" }]);
    expect(await readDozoGroupLeader(db, "group-1")).toBe("bot-1");
    expect(calls[0]!.values).toEqual(["group-1"]);
    expect(await readDozoGroupLeader(fakeDb().db, "group-1")).toBeNull();
  });

  it("upserts a leader and deletes the row on null", async () => {
    const { db, calls } = fakeDb();
    await writeDozoGroupLeader(db, { groupId: "group-1", spaceId: "space-1", botId: "bot-1" });
    await writeDozoGroupLeader(db, { groupId: "group-1", spaceId: "space-1", botId: null });
    expect(calls[0]!.sql).toContain("ON CONFLICT");
    expect(calls[0]!.values).toEqual(["group-1", "bot-1", "space-1"]);
    expect(calls[1]).toEqual({
      sql: 'DELETE FROM dozo_group_leaders WHERE "groupId" = ?',
      values: ["group-1"],
    });
  });
});

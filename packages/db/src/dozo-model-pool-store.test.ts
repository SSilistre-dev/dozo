import { describe, expect, it, vi } from "vitest";
import { Prisma } from "./database/client.js";
import {
  endAccountWaits,
  holdParkedRunForChat,
  lockRunChat,
  modelPoolsTurnedOff,
  queueRunForAccount,
  readAccountWaits,
  readConnectionRests,
  readParkedRunIds,
  setModelPoolMember,
  setModelPoolTurnedOff,
} from "./dozo-model-pool-store.js";

// The SQL itself runs in dozo-model-pool-store.postgres.test.ts; this holds what each call sends
// and how it reads the answer, without a database.

function fakeDb(answers: { query?: unknown[]; execute?: number } = {}) {
  return {
    $queryRaw: vi.fn(
      async (_strings: TemplateStringsArray, ..._values: unknown[]) => answers.query ?? [],
    ),
    $executeRaw: vi.fn(
      async (_strings: TemplateStringsArray, ..._values: unknown[]) => answers.execute ?? 0,
    ),
  };
}

const owner = { userId: "user-1", credentialId: "connection-a" };

describe("setModelPoolMember", () => {
  it("takes a connection out of the pool", async () => {
    const db = fakeDb();
    expect(await setModelPoolMember(db as never, owner, false)).toBe(true);
    expect(db.$executeRaw.mock.calls[0]?.[0].join("?")).toContain("DELETE FROM");
    expect(db.$executeRaw.mock.calls[0]?.slice(1)).toEqual(["connection-a", "user-1"]);
  });

  it("adds the owner's connection", async () => {
    const db = fakeDb({ execute: 1 });
    expect(await setModelPoolMember(db as never, owner, true)).toBe(true);
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it("says whether a connection that added nothing was already pooled", async () => {
    expect(
      await setModelPoolMember(fakeDb({ query: [{ found: true }] }) as never, owner, true),
    ).toBe(true);
    expect(
      await setModelPoolMember(fakeDb({ query: [{ found: false }] }) as never, owner, true),
    ).toBe(false);
    expect(await setModelPoolMember(fakeDb({ query: [] }) as never, owner, true)).toBe(false);
  });
});

describe("readConnectionRests", () => {
  it("asks nothing for no connections", async () => {
    const db = fakeDb();
    expect(
      await readConnectionRests(db as never, { userId: "user-1", credentialIds: [], modelId: "m" }),
    ).toEqual([]);
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it("reads the given connections, pooled or not, for the model and returns the rows", async () => {
    const rows = [{ credentialId: "connection-a", resetsAt: null }];
    const db = fakeDb({ query: rows });
    expect(
      await readConnectionRests(db as never, {
        userId: "user-1",
        credentialIds: ["connection-a", "connection-b"],
        modelId: "model-1",
      }),
    ).toBe(rows);
    const [strings, ...values] = db.$queryRaw.mock.calls[0]!;
    expect(strings.join("?")).not.toContain("dozo_model_pool_members");
    expect(values).toEqual([
      ["connection-a", "connection-b"],
      ["", ""],
      expect.objectContaining({ values: ["model-1"] }),
      "user-1",
    ]);
  });

  it("reads a rest of any model without one, and pairs each connection with its account", async () => {
    const db = fakeDb();
    await readConnectionRests(db as never, {
      userId: "user-1",
      credentialIds: ["connection-a", "connection-b"],
      accounts: new Map([["connection-b", "account:abc"]]),
    });
    const [strings, ...values] = db.$queryRaw.mock.calls[0]!;
    expect(values.slice(0, 2)).toEqual([
      ["connection-a", "connection-b"],
      ["", "account:abc"],
    ]);
    expect(values[2]).toMatchObject({ values: [] });
    expect(strings.join("?")).toContain('cd."holder" = a."account"');
  });
});

describe("a pool turned off", () => {
  const provider = { userId: "user-1", provider: "provider-a" };

  it("is read, kept and forgotten for the person and provider", async () => {
    expect(
      await modelPoolsTurnedOff(fakeDb({ query: [{ provider: "provider-a" }] }) as never, "user-1"),
    ).toEqual(["provider-a"]);
    const db = fakeDb();
    await setModelPoolTurnedOff(db as never, provider, true);
    await setModelPoolTurnedOff(db as never, provider, false);
    expect(db.$executeRaw.mock.calls.map((call) => call[0].join("?"))).toEqual([
      expect.stringContaining("INSERT INTO"),
      expect.stringContaining("DELETE FROM"),
    ]);
    expect(db.$executeRaw.mock.calls[1]?.slice(1)).toEqual(["user-1", "provider-a"]);
  });
});

describe("account waits", () => {
  const now = new Date("2026-11-20T12:00:00.000Z");

  it("asks nothing for no runs, and reads each waiting run's time", async () => {
    const none = fakeDb();
    expect(await readAccountWaits(none as never, [], now)).toEqual(new Map());
    expect(none.$queryRaw).not.toHaveBeenCalled();
    const opensAt = new Date("2026-11-20T14:00:00.000Z");
    expect(
      await readAccountWaits(
        fakeDb({ query: [{ runId: "run-1", opensAt }] }) as never,
        ["run-1"],
        now,
      ),
    ).toEqual(new Map([["run-1", opensAt]]));
  });

  it("names the runs a changed model started", async () => {
    const runs = [{ id: "run-1", spaceId: "space-1" }];
    expect(await endAccountWaits(fakeDb({ query: runs }) as never, "user-1", now)).toBe(runs);
  });

  function waitDb(unread: boolean) {
    const tx = {
      ...fakeDb(),
      run: { updateMany: vi.fn() },
      steeringMessage: { findFirst: vi.fn(async () => (unread ? { id: "steering-1" } : null)) },
    };
    const db = { $transaction: vi.fn(async (work: (client: typeof tx) => unknown) => work(tx)) };
    return { tx, db };
  }
  const run = {
    id: "run-1",
    spaceId: "space-1",
    userId: "user-1",
    threadId: "thread-1",
    botId: "bot-1",
  };
  const plan = () => ({ wakeAt: new Date("2026-11-20T13:00:00.000Z"), known: true });

  it("changes nothing when the plan gives no time", async () => {
    const { tx, db } = waitDb(false);
    expect(
      await queueRunForAccount(db as never, run, { workerId: "w", fence: 1 }, now, () => undefined),
    ).toBeUndefined();
    expect(tx.run.updateMany).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it("does not queue a run while its chat holds a message for the bot nobody has read, under the chat's lock", async () => {
    const { tx, db } = waitDb(true);
    expect(
      await queueRunForAccount(db as never, run, { workerId: "w", fence: 1 }, now, plan),
    ).toBeUndefined();
    const lock = Prisma.sql(...tx.$queryRaw.mock.calls[0]!);
    expect(lock.sql).toMatch(/FROM "threads" WHERE\s+"id" = ANY\(\?::text\[\]\)/);
    expect(lock.sql).toContain("FOR UPDATE");
    expect(lock.values).toEqual([["thread-1"]]);
    expect(tx.$queryRaw).toHaveBeenCalledBefore(tx.steeringMessage.findFirst);
    expect(tx.steeringMessage.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { botId: "bot-1", claimedAt: null, message: { threadId: "thread-1" } },
      }),
    );
    expect(tx.run.updateMany).not.toHaveBeenCalled();
  });
});

describe("a woken run and its chat", () => {
  const now = new Date("2026-11-20T12:00:00.000Z");
  const until = new Date("2026-11-20T12:05:00.000Z");

  it("holds a due run only while another works in its chat under a live lease", async () => {
    const db = fakeDb({ query: [{ spaceId: "space-1" }] });
    expect(await holdParkedRunForChat(db as never, "run-1", now, until)).toEqual({
      spaceId: "space-1",
    });
    const sql = db.$queryRaw.mock.calls[0]?.[0].join("?") ?? "";
    expect(sql).toContain('"leaseExpiresAt" >');
    expect(sql).toContain('r."wakeAt" <=');
  });

  it("fails rather than start a run it cannot read the hold of", async () => {
    await expect(
      holdParkedRunForChat(fakeDb({ query: [{ other: 1 }] }) as never, "run-1", now, until),
    ).rejects.toThrow();
    expect(await holdParkedRunForChat(fakeDb() as never, "run-1", now, until)).toBeUndefined();
  });

  it("locks the run's chat, and reads only runs not yet due as waiting", async () => {
    const lock = fakeDb();
    await lockRunChat(lock as never, "run-1");
    expect(lock.$queryRaw.mock.calls[0]?.[0].join("?")).toContain("FOR UPDATE");
    const parked = fakeDb({ query: [{ runId: "run-2" }] });
    expect(await readParkedRunIds(parked as never, "bot-1", now)).toEqual(["run-2"]);
    expect(parked.$queryRaw.mock.calls[0]?.[0].join("?")).toContain('r."wakeAt" >');
  });
});

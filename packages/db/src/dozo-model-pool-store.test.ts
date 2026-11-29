import { describe, expect, it, vi } from "vitest";
import {
  endAccountWaits,
  joinDefaultModelPool,
  modelPoolTurnedOff,
  queueRunForAccount,
  readAccountWaits,
  readModelPool,
  readModelPoolMembers,
  recordModelConnectionCooldown,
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

describe("readModelPool", () => {
  it("asks nothing for no connections", async () => {
    const db = fakeDb();
    expect(
      await readModelPool(db as never, { userId: "user-1", credentialIds: [], modelId: "m" }),
    ).toEqual([]);
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it("reads the given connections for the model and returns the rows", async () => {
    const rows = [{ credentialId: "connection-a", resetsAt: null }];
    const db = fakeDb({ query: rows });
    expect(
      await readModelPool(db as never, {
        userId: "user-1",
        credentialIds: ["connection-a", "connection-b"],
        modelId: "model-1",
      }),
    ).toBe(rows);
    expect(db.$queryRaw.mock.calls[0]?.slice(1)).toEqual([
      ["connection-a", "connection-b"],
      ["", ""],
      "model-1",
      "user-1",
    ]);
  });

  it("pairs each connection with its subscription account, '' for none", async () => {
    const db = fakeDb();
    await readModelPool(db as never, {
      userId: "user-1",
      credentialIds: ["connection-a", "connection-b"],
      modelId: "model-1",
      accounts: new Map([["connection-b", "account:abc"]]),
    });
    expect(db.$queryRaw.mock.calls[0]?.slice(1, 3)).toEqual([
      ["connection-a", "connection-b"],
      ["", "account:abc"],
    ]);
    expect(db.$queryRaw.mock.calls[0]?.[0].join("?")).toContain('cd."holder" = a."account"');
  });
});

describe("readModelPoolMembers", () => {
  it("asks nothing for no connections", async () => {
    const db = fakeDb();
    expect(
      await readModelPoolMembers(db as never, { userId: "user-1", credentialIds: [] }),
    ).toEqual([]);
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it("reads the given connections with a rest of any model", async () => {
    const rows = [{ credentialId: "connection-a", resetsAt: new Date("2026-11-20T13:00:00Z") }];
    const db = fakeDb({ query: rows });
    expect(
      await readModelPoolMembers(db as never, {
        userId: "user-1",
        credentialIds: ["connection-a", "connection-b"],
      }),
    ).toBe(rows);
    expect(db.$queryRaw.mock.calls[0]?.[0].join("?")).not.toContain('"modelId" IN');
    expect(db.$queryRaw.mock.calls[0]?.slice(1)).toEqual([
      ["connection-a", "connection-b"],
      ["", ""],
      "user-1",
    ]);
  });
});

describe("recordModelConnectionCooldown", () => {
  const rest = {
    userId: "user-1",
    credentialId: "connection-a",
    reason: "rejected" as const,
    resetsAt: new Date("2026-11-20T13:00:00Z"),
    observedAt: new Date("2026-11-20T12:00:00Z"),
  };

  it("rests the whole connection when no model is given", async () => {
    const db = fakeDb({ execute: 1 });
    expect(await recordModelConnectionCooldown(db as never, { ...rest, modelId: null })).toBe(true);
    expect(db.$executeRaw.mock.calls[0]?.slice(1)).toEqual([
      "",
      null,
      "rejected",
      // As instants with their zone, so a database in another zone stores the same moment.
      rest.resetsAt.toISOString(),
      rest.observedAt.toISOString(),
      "connection-a",
      "user-1",
      // How long a key refused again rests, and that a refusal while it rests changes nothing
      // (dozo-model-rests.postgres.test.ts).
      expect.objectContaining({ strings: [expect.stringContaining("'rejected'")] }),
      expect.objectContaining({ strings: [expect.stringContaining("NOT (")] }),
    ]);
  });

  it("says when nothing was written, as for a connection not pooled", async () => {
    const db = fakeDb({ execute: 0 });
    expect(
      await recordModelConnectionCooldown(db as never, {
        ...rest,
        modelId: "model-1",
        reason: "exhausted",
      }),
    ).toBe(false);
    expect(db.$executeRaw.mock.calls[0]?.[1]).toBe("model-1");
  });

  it("writes the account a subscription's rest belongs to", async () => {
    const db = fakeDb({ execute: 1 });
    await recordModelConnectionCooldown(db as never, {
      ...rest,
      modelId: "model-1",
      reason: "exhausted",
      holder: "account:abc",
    });
    expect(db.$executeRaw.mock.calls[0]?.slice(1, 4)).toEqual([
      "model-1",
      "account:abc",
      "exhausted",
    ]);
  });
});

describe("a pool turned off", () => {
  const provider = { userId: "user-1", provider: "provider-a" };

  it("is read, kept and forgotten for the person and provider", async () => {
    expect(await modelPoolTurnedOff(fakeDb({ query: [{ off: true }] }) as never, provider)).toBe(
      true,
    );
    expect(await modelPoolTurnedOff(fakeDb({ query: [] }) as never, provider)).toBe(false);
    const db = fakeDb();
    await setModelPoolTurnedOff(db as never, provider, true);
    await setModelPoolTurnedOff(db as never, provider, false);
    expect(db.$executeRaw.mock.calls.map((call) => call[0].join("?"))).toEqual([
      expect.stringContaining("INSERT INTO"),
      expect.stringContaining("DELETE FROM"),
    ]);
    expect(db.$executeRaw.mock.calls[1]?.slice(1)).toEqual(["user-1", "provider-a"]);
  });

  it("is left alone when there is no second connection to join", async () => {
    const db = fakeDb({ execute: 2 });
    expect(await joinDefaultModelPool(db as never, { ...provider, credentialIds: ["a"] })).toBe(0);
    expect(db.$executeRaw).not.toHaveBeenCalled();
    expect(
      await joinDefaultModelPool(db as never, { ...provider, credentialIds: ["a", "b"] }),
    ).toBe(2);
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
    expect(
      await endAccountWaits(fakeDb({ query: [{ id: "run-1" }] }) as never, "user-1", now),
    ).toEqual(["run-1"]);
  });

  it("changes nothing when the plan gives no time", async () => {
    const tx = { ...fakeDb(), run: { updateMany: vi.fn() } };
    const db = { $transaction: vi.fn(async (work: (client: typeof tx) => unknown) => work(tx)) };
    const run = { id: "run-1", spaceId: "space-1", userId: "user-1" };
    expect(
      await queueRunForAccount(db as never, run, { workerId: "w", fence: 1 }, now, () => undefined),
    ).toBeUndefined();
    expect(tx.run.updateMany).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
});

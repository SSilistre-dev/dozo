import type * as Db from "@rakazo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  /** The latest rest of each connection that rested. */
  rests: new Map<string, Date>(),
  /** Providers whose pool the person turned off. */
  off: new Set<string>(),
  readConnectionRests: vi.fn(),
  modelPoolsTurnedOff: vi.fn(),
  setModelPoolTurnedOff: vi.fn(),
}));

vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  readConnectionRests: db.readConnectionRests,
  modelPoolsTurnedOff: db.modelPoolsTurnedOff,
  setModelPoolTurnedOff: db.setModelPoolTurnedOff,
}));

import { readDozoModelPool, setDozoModelPool } from "./dozo-model-pool-settings.js";
import { serializeModelSecret } from "./models/model-secret.js";

const now = Date.UTC(2026, 10, 20, 12);
const HOUR = 60 * 60_000;
const USER = "user-1";

const key = (id: string) => serializeModelSecret({ kind: "api_key", key: `fake-key-${id}` });
const signInAs = (accountId: string) =>
  serializeModelSecret({
    kind: "oauth",
    credential: {
      type: "oauth",
      access: "fake-access",
      refresh: "fake-refresh",
      expires: 1,
      accountId,
    },
  });
const signIn = signInAs("account-1");
const signedOut = JSON.stringify({ kind: "oauth", reconnectRequired: true });

/** Connections in the order added: provider-a's a, b, s (a subscription sign-in), then others. */
function deps(
  connections: { id: string; provider: string; secret?: string }[] = [
    { id: "a", provider: "provider-a" },
    { id: "b", provider: "provider-a" },
    { id: "s", provider: "provider-a", secret: signIn },
    { id: "z", provider: "provider-z" },
  ],
) {
  const secrets = Object.fromEntries(
    connections.map((connection) => [
      `secret-${connection.id}`,
      connection.secret ?? key(connection.id),
    ]),
  );
  return {
    deps: {
      prisma: {
        userModelCredential: {
          findMany: vi.fn(async () =>
            connections.map(({ id, provider }) => ({ id, provider, secretId: `secret-${id}` })),
          ),
        },
        secret: {
          findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
            secrets[where.id] ? { id: where.id, ciphertext: `sealed-${where.id}` } : null,
          ),
        },
      },
      secretStore: { load: vi.fn(async (_ciphertext: string, id: string) => secrets[id]) },
    } as never,
  };
}

beforeEach(() => {
  db.rests = new Map();
  db.off = new Set();
  db.modelPoolsTurnedOff.mockReset().mockImplementation(async () => [...db.off]);
  db.setModelPoolTurnedOff
    .mockReset()
    .mockImplementation(async (_db, owner: { provider: string }, off: boolean) => {
      if (off) db.off.add(owner.provider);
      else db.off.delete(owner.provider);
    });
  db.readConnectionRests.mockReset().mockImplementation(async (_prisma, scope) =>
    scope.credentialIds.map((id: string) => ({
      credentialId: id,
      resetsAt: db.rests.get(id) ?? null,
    })),
  );
});

describe("readDozoModelPool", () => {
  it("pools a provider's connections by default, and reading it writes nothing", async () => {
    expect(await readDozoModelPool(deps().deps, USER, now)).toEqual({
      connections: [
        { credentialId: "a", pooled: true },
        { credentialId: "b", pooled: true },
        { credentialId: "s", pooled: true },
      ],
    });
    expect(db.setModelPoolTurnedOff).not.toHaveBeenCalled();
  });

  it("offers a pool where two connections of one provider may join one, sign-ins included", async () => {
    db.off = new Set(["provider-a"]);
    expect(await readDozoModelPool(deps().deps, USER, now)).toEqual({
      connections: [
        { credentialId: "a", pooled: false },
        { credentialId: "b", pooled: false },
        { credentialId: "s", pooled: false },
      ],
    });
    expect(db.readConnectionRests).toHaveBeenCalledWith(expect.anything(), {
      userId: USER,
      credentialIds: ["a", "b", "s"],
      accounts: new Map([["s", expect.stringMatching(/^account:[0-9a-f]{32}$/)]]),
    });
  });

  it("offers one sign-in per account, and none that must be made again", async () => {
    const twice = deps([
      { id: "a", provider: "provider-a" },
      { id: "s", provider: "provider-a", secret: signIn },
      { id: "t", provider: "provider-a", secret: signIn },
      { id: "u", provider: "provider-a", secret: signedOut },
      { id: "v", provider: "provider-a", secret: signInAs("account-2") },
    ]);
    expect(
      (await readDozoModelPool(twice.deps, USER, now)).connections.map(
        (entry) => entry.credentialId,
      ),
    ).toEqual(["a", "s", "v"]);
    await expect(
      setDozoModelPool(twice.deps, USER, { credentialId: "t", pooled: true }, now),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
  });

  it("shows when a resting member opens, and nothing for a rest that ended", async () => {
    db.rests = new Map([
      ["a", new Date(now + 2 * HOUR)],
      ["b", new Date(now - HOUR)],
    ]);
    expect(await readDozoModelPool(deps().deps, USER, now)).toEqual({
      connections: [
        { credentialId: "a", pooled: true, opensAt: new Date(now + 2 * HOUR).toISOString() },
        { credentialId: "b", pooled: true },
        { credentialId: "s", pooled: true },
      ],
    });
  });

  it("calls none pooled, and shows no rest, where the person turned the pool off", async () => {
    db.off = new Set(["provider-a"]);
    db.rests = new Map([["a", new Date(now + HOUR)]]);
    expect(await readDozoModelPool(deps().deps, USER, now)).toEqual({
      connections: [
        { credentialId: "a", pooled: false },
        { credentialId: "b", pooled: false },
        { credentialId: "s", pooled: false },
      ],
    });
  });

  it("offers the first five connections added, and groups a renamed provider id with its own", async () => {
    const many = deps([
      ...["1", "2", "3", "4", "5", "6"].map((id) => ({ id, provider: "provider-a" })),
      { id: "x", provider: "azure" },
      { id: "y", provider: "azure-openai-responses" },
    ]);
    const pool = await readDozoModelPool(many.deps, USER, now);
    expect(pool.connections.map((entry) => entry.credentialId)).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "x",
      "y",
    ]);
  });
});

describe("setDozoModelPool", () => {
  it("pools every offered connection of the provider", async () => {
    db.off = new Set(["provider-a"]);
    const { deps: poolDeps } = deps([
      { id: "a", provider: "provider-a" },
      { id: "b", provider: "provider-a" },
      { id: "s", provider: "provider-a", secret: signedOut },
      { id: "z", provider: "provider-z" },
    ]);
    const result = await setDozoModelPool(poolDeps, USER, { credentialId: "b", pooled: true }, now);
    expect(result).toEqual({
      provider: "provider-a",
      pool: {
        connections: [
          { credentialId: "a", pooled: true },
          { credentialId: "b", pooled: true },
        ],
      },
    });
    expect(db.setModelPoolTurnedOff.mock.calls).toEqual([
      [expect.anything(), { userId: USER, provider: "provider-a" }, false],
    ]);
  });

  it("takes every connection of the provider out", async () => {
    const result = await setDozoModelPool(
      deps().deps,
      USER,
      { credentialId: "a", pooled: false },
      now,
    );
    expect(result.pool.connections.every((entry) => !entry.pooled)).toBe(true);
    expect(db.setModelPoolTurnedOff).toHaveBeenCalledWith(
      expect.anything(),
      { userId: USER, provider: "provider-a" },
      true,
    );
  });

  it("keeps the pool off once turned off, where it would otherwise be on", async () => {
    await setDozoModelPool(deps().deps, USER, { credentialId: "a", pooled: false }, now);
    const pool = await readDozoModelPool(deps().deps, USER, now);
    expect(pool.connections.every((entry) => !entry.pooled)).toBe(true);
    await setDozoModelPool(deps().deps, USER, { credentialId: "a", pooled: true }, now);
    expect(db.off.has("provider-a")).toBe(false);
  });

  it("refuses a connection that may not join, and one that is not the person's", async () => {
    await expect(
      setDozoModelPool(deps().deps, USER, { credentialId: "z", pooled: true }, now),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    await expect(
      setDozoModelPool(deps().deps, USER, { credentialId: "theirs", pooled: true }, now),
    ).rejects.toMatchObject({ kind: "NOT_FOUND" });
    expect(db.setModelPoolTurnedOff).not.toHaveBeenCalled();
  });
});

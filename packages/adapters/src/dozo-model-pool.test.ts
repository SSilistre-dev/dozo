import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentRunRequest } from "@rakazo/adapter-kit";
import { POOL_REFUSED_COOLDOWN_MS } from "@rakazo/core";
import type * as Db from "@rakazo/db";
import { personalModelIn } from "@rakazo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  /** The latest rest of each connection that rested. */
  rests: new Map<string, Date>(),
  /** Providers whose pool the person turned off. */
  off: new Set<string>(),
  /** What the pool last asked the person's connections for. */
  asked: undefined as unknown,
  readConnectionRests: vi.fn(),
  modelPoolsTurnedOff: vi.fn(),
  findModelCredentialById: vi.fn(),
  recordModelRest: vi.fn(),
}));

vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  readConnectionRests: db.readConnectionRests,
  modelPoolsTurnedOff: db.modelPoolsTurnedOff,
  findModelCredentialById: db.findModelCredentialById,
  recordModelRest: db.recordModelRest,
}));

import type { RunModelPool } from "./dozo-model-pool.js";
import {
  connectionOutReason,
  loadRunModelPool,
  poolResetAt,
  skipsPoolMember,
  switchAfterFailure,
  withPoolMembers,
  withRunModelPool,
} from "./dozo-model-pool.js";
import { outResetAt } from "./dozo-model-pool-reasons.js";
import { serializeModelSecret } from "./models/model-secret.js";
import { OAUTH_RECONNECT_REQUIRED_ERROR } from "./runtime/pi/models/pi-oauth.js";

const now = Date.UTC(2026, 10, 20, 12);
const HOUR = 60 * 60_000;
const USER = "user-1";
const MODEL = "model-1";

const credential = (id: string) =>
  ({ id, userId: USER, provider: "provider-a", defaultModel: null, thinkingLevel: null }) as never;

const signIn = (accountId?: string, reconnectRequired = false) =>
  reconnectRequired
    ? JSON.stringify({ kind: "oauth", reconnectRequired: true })
    : serializeModelSecret({
        kind: "oauth",
        credential: {
          type: "oauth",
          access: "fake-access",
          refresh: "fake-refresh",
          expires: 1,
          ...(accountId ? { accountId } : {}),
        },
      });

/**
 * Connections a to e of provider-a, added in that order: c is a subscription sign-in, d's secret is
 * gone and e's no longer parses. `more` adds connections after them, by id and secret.
 */
function deps(more: Record<string, string> = {}) {
  const secrets: Record<string, string> = {
    "secret-a": serializeModelSecret({ kind: "api_key", key: "fake-key-a" }),
    "secret-b": serializeModelSecret({ kind: "api_key", key: "fake-key-b" }),
    "secret-c": signIn("account-1"),
    "secret-e": '{"kind":"openai_compatible"}',
    ...Object.fromEntries(Object.entries(more).map(([id, secret]) => [`secret-${id}`, secret])),
  };
  return {
    prisma: {
      userModelCredential: {
        findMany: vi.fn(async (query: { where: unknown }) => {
          db.asked = query.where;
          return ["a", "b", "c", "d", "e", ...Object.keys(more)].map((id) => ({
            id,
            secretId: `secret-${id}`,
          }));
        }),
      },
      secret: {
        findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
          secrets[where.id] ? { id: where.id, ciphertext: `sealed-${where.id}` } : null,
        ),
      },
    },
    secretStore: { load: vi.fn(async (_ciphertext: string, id: string) => secrets[id]) },
  } as never;
}

const run = { userId: USER, spaceId: "space-1", modelPinned: false };
const selected = (id = "a") => ({ provider: "provider-a", id: MODEL, credential: credential(id) });

beforeEach(() => {
  db.rests = new Map();
  db.off = new Set();
  db.readConnectionRests.mockReset().mockImplementation(async (_prisma, scope) =>
    scope.credentialIds.map((id: string) => ({
      credentialId: id,
      resetsAt: db.rests.get(id) ?? null,
    })),
  );
  db.modelPoolsTurnedOff.mockReset().mockImplementation(async () => [...db.off]);
  db.findModelCredentialById
    .mockReset()
    .mockImplementation(async (_prisma, _scope, id: string) => credential(id));
  db.recordModelRest.mockReset().mockResolvedValue(true);
});

describe("loadRunModelPool", () => {
  it("does not read pool settings or open secrets for a single visible connection", async () => {
    const single = {
      prisma: {
        userModelCredential: {
          findMany: vi.fn(async () => [{ id: "a", secretId: "secret-a" }]),
        },
      },
      secretStore: { load: vi.fn() },
    };
    expect(await loadRunModelPool(single as never, run, selected(), now)).toBeUndefined();
    expect(single.prisma.userModelCredential.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: personalModelIn(run, "provider-a") }),
    );
    expect(db.modelPoolsTurnedOff).not.toHaveBeenCalled();
    expect(single.secretStore.load).not.toHaveBeenCalled();
  });

  it("has no pool where the person turned it off, for a pinned run or the deployment's model", async () => {
    db.off = new Set(["provider-a"]);
    const disabled = deps() as { secretStore: { load: ReturnType<typeof vi.fn> } };
    expect(await loadRunModelPool(disabled as never, run, selected(), now)).toBeUndefined();
    expect(disabled.secretStore.load).not.toHaveBeenCalled();
    db.off = new Set();
    expect(
      await loadRunModelPool(deps(), { ...run, modelPinned: true }, selected(), now),
    ).toBeUndefined();
    expect(
      await loadRunModelPool(deps(), run, { ...selected(), credential: null }, now),
    ).toBeUndefined();
  });

  it("has no pool for a chosen connection past the first five a pool may hold", async () => {
    const more = Object.fromEntries(
      ["f", "g", "h"].map((id) => [id, serializeModelSecret({ kind: "api_key", key: id })]),
    );
    expect(await loadRunModelPool(deps(more), run, selected("h"), now)).toBeUndefined();
    expect((await loadRunModelPool(deps(more), run, selected(), now))?.members).toEqual([
      "b",
      "c",
      "f",
      "g",
    ]);
  });

  it("starts on the chosen connection with the other open connections after it", async () => {
    const pool = await loadRunModelPool(deps(), run, selected(), now);
    // c signs in with a subscription and joins; d and e cannot be read.
    expect(pool).toMatchObject({ credential: { id: "a" }, members: ["b", "c"] });
    expect(pool?.opensAt).toBeUndefined();
  });

  it("reads only connections the organization of the run's own Space lets it use", async () => {
    // The chosen one rests, so the run starts on another, read in the same Space.
    db.rests.set("a", new Date(now + HOUR));
    await loadRunModelPool(deps(), run, selected(), now);
    expect(db.asked).toEqual(personalModelIn(run, "provider-a"));
    expect(JSON.stringify(db.asked)).toContain("space-1");
    expect(db.findModelCredentialById.mock.calls[0]?.[1]).toMatchObject({ spaceId: "space-1" });
  });

  it("counts one subscription account once, however many connections signed in to it", async () => {
    const pool = await loadRunModelPool(
      deps({ f: signIn("account-1"), g: signIn("account-2") }),
      run,
      selected(),
      now,
    );
    expect(pool?.members).toEqual(["b", "c", "g"]);
  });

  it("leaves out a sign-in that must be made again, and starts past the chosen one when it is that", async () => {
    const dead = { f: signIn("account-2", true) };
    expect((await loadRunModelPool(deps(dead), run, selected(), now))?.members).toEqual(["b", "c"]);
    const chosenDead = await loadRunModelPool(deps(dead), run, selected("f"), now);
    expect(chosenDead).toMatchObject({ credential: { id: "a" }, members: ["b", "c"] });
  });

  it("reads rests for each subscription's account", async () => {
    await loadRunModelPool(deps(), run, selected(), now);
    const last = db.readConnectionRests.mock.calls.at(-1)?.[1];
    expect(last.credentialIds).toEqual(["a", "b", "c"]);
    expect([...last.accounts]).toEqual([["c", expect.stringMatching(/^account:[0-9a-f]{32}$/)]]);
    expect(JSON.stringify([...last.accounts])).not.toContain("account-1");
  });

  it("is no pool when the pool cannot be read", async () => {
    db.readConnectionRests.mockRejectedValue(new Error("relation does not exist"));
    expect(await loadRunModelPool(deps(), run, selected(), now)).toBeUndefined();
  });

  it("is no pool when only the chosen connection may join", async () => {
    const lone = deps() as unknown as { secretStore: { load: ReturnType<typeof vi.fn> } };
    // The others' secrets cannot be read.
    lone.secretStore.load.mockImplementation(async (_ciphertext: string, id: string) =>
      id === "secret-a" ? serializeModelSecret({ kind: "api_key", key: "fake-key-a" }) : undefined,
    );
    expect(await loadRunModelPool(lone as never, run, selected(), now)).toBeUndefined();
  });

  it("skips a connection that ran out until its reset, then takes it back", async () => {
    db.rests.set("a", new Date(now + HOUR));
    const resting = await loadRunModelPool(deps(), run, selected(), now);
    expect(resting).toMatchObject({ credential: { id: "b" }, members: ["c"] });
    expect(db.findModelCredentialById).toHaveBeenCalledWith(
      expect.anything(),
      run,
      "b",
      "provider-a",
    );
    const reopened = await loadRunModelPool(deps(), run, selected(), now + HOUR);
    expect(reopened).toMatchObject({ credential: { id: "a" }, members: ["b", "c"] });
  });

  it("tries only the connection that opens first when every one rests", async () => {
    db.rests.set("a", new Date(now + 2 * HOUR));
    db.rests.set("b", new Date(now + HOUR));
    db.rests.set("c", new Date(now + 3 * HOUR));
    expect(await loadRunModelPool(deps(), run, selected(), now)).toMatchObject({
      credential: { id: "b" },
      members: [],
      opensAt: now + HOUR,
    });
  });

  it("stays on the chosen connection when the next one has gone meanwhile", async () => {
    db.rests.set("a", new Date(now + HOUR));
    db.findModelCredentialById.mockResolvedValue(null);
    expect(await loadRunModelPool(deps(), run, selected(), now)).toMatchObject({
      credential: { id: "a" },
    });
  });

  it("rests a connection until the provider's reset, or the whole connection for a refused key", async () => {
    vi.useFakeTimers({ now });
    try {
      const pool = await loadRunModelPool(deps(), run, selected(), now);
      await pool?.recordOut("a", MODEL, "exhausted", now + 5 * HOUR);
      await pool?.recordOut("b", MODEL, "rejected");
      expect(db.recordModelRest.mock.calls.map(([, rest]) => rest)).toEqual([
        {
          userId: USER,
          credentialId: "a",
          modelId: MODEL,
          reason: "exhausted",
          resetsAt: new Date(now + 5 * HOUR),
          observedAt: new Date(now),
        },
        {
          userId: USER,
          credentialId: "b",
          modelId: null,
          reason: "rejected",
          // A refused key rests a few minutes first, longer only if refused again (the store).
          resetsAt: new Date(now + POOL_REFUSED_COOLDOWN_MS),
          observedAt: new Date(now),
        },
      ]);
      // A subscription that ran out rests for its account; a refused one only for this sign-in.
      await pool?.recordOut("c", MODEL, "exhausted");
      await pool?.recordOut("c", MODEL, "rejected");
      const [exhausted, rejected] = db.recordModelRest.mock.calls.slice(2).map(([, rest]) => rest);
      expect(exhausted.holder).toMatch(/^account:[0-9a-f]{32}$/);
      expect(rejected).not.toHaveProperty("holder");
    } finally {
      vi.useRealTimers();
    }
  });
});

const pool = (members: string[]): RunModelPool => ({
  provider: "provider-a",
  modelId: MODEL,
  credential: credential("a"),
  members,
  recordOut: vi.fn(async () => true),
});

describe("withPoolMembers", () => {
  const backups = [
    { provider: "provider-a", modelId: MODEL, credentialId: "b" },
    { provider: "provider-z", modelId: "other" },
  ];
  const running = { provider: "provider-a", modelId: MODEL, connectionId: "a" };

  it("puts the pool's other connections first, each once", () => {
    expect(withPoolMembers(pool(["b", "c"]), running, "low", backups)).toEqual([
      { provider: "provider-a", modelId: MODEL, credentialId: "b", thinkingLevel: "low" },
      { provider: "provider-a", modelId: MODEL, credentialId: "c", thinkingLevel: "low" },
      { provider: "provider-z", modelId: "other" },
    ]);
  });

  it("leaves the backups alone without a pool, or for a run that started elsewhere", () => {
    expect(withPoolMembers(undefined, running, null, backups)).toBe(backups);
    expect(withPoolMembers(pool([]), running, null, backups)).toBe(backups);
    expect(withPoolMembers(pool(["b"]), { ...running, modelId: "other" }, null, backups)).toBe(
      backups,
    );
    expect(
      withPoolMembers(pool(["b"]), { ...running, provider: "provider-z" }, null, backups),
    ).toBe(backups);
    expect(withPoolMembers(pool(["b"]), { ...running, connectionId: "b" }, null, backups)).toBe(
      backups,
    );
  });
});

const failure = (errorMessage: string) => ({ errorMessage }) as AssistantMessage;

describe("connectionOutReason", () => {
  it("tells a connection that ran out from a failure that clears on its own", () => {
    expect(connectionOutReason(failure("402 Insufficient credits. Add more credits."))).toBe(
      "exhausted",
    );
    expect(connectionOutReason(failure("401 invalid_api_key"))).toBe("rejected");
    expect(connectionOutReason(failure("429 Rate limit reached: 60 requests per minute"))).toBe(
      undefined,
    );
    expect(connectionOutReason(failure("503 Service unavailable"))).toBeUndefined();
    // A limit that names billing but neither says it is spent nor gives a far reset is short.
    expect(
      connectionOutReason(failure("429 Rate limit reached. See billing for your limits.")),
    ).toBeUndefined();
    expect(connectionOutReason(failure('429 Limit reached {"retry-after":"7200"}'))).toBe(
      "exhausted",
    );
  });

  it("reads no words from an error whose message sits outside errorMessage", () => {
    // Billing makes the limit no short window, but errorMessage itself says nothing.
    const wrapped = { status: 429, message: "Limit reached. See billing." } as never;
    expect(connectionOutReason(wrapped)).toBeUndefined();
  });
});

describe("poolResetAt", () => {
  it("reads a subscription window's reset in words, after the provider's reset headers", () => {
    expect(
      poolResetAt("You have hit your ChatGPT usage limit (plus plan). Try again in ~90 min.", now),
    ).toBe(now + 90 * 60_000);
    expect(poolResetAt("Usage limit reached. Try again in 3 hours.", now)).toBe(now + 3 * HOUR);
    expect(poolResetAt("Weekly limit reached, try again in 2 days", now)).toBe(now + 48 * HOUR);
    expect(poolResetAt('429 {"retry-after":"7200"} Try again in 5 min', now)).toBe(now + 2 * HOUR);
    expect(poolResetAt("402 Insufficient credits.", now)).toBeUndefined();
  });
});

describe("outResetAt", () => {
  it("names no reset for an error without a message", () => {
    expect(outResetAt({}, now)).toBeUndefined();
  });
});

describe("switchAfterFailure and skipsPoolMember", () => {
  const request = () => ({ runId: "run" }) as unknown as AgentRunRequest;

  it("rests the connection that ran out and lets the pool take the call", async () => {
    const runPool = pool(["b"]);
    const state = { request: withRunModelPool(request(), runPool) };
    const seen: boolean[] = [];
    const switched = await switchAfterFailure(
      state,
      { id: MODEL, connectionId: "a" },
      failure('429 quota exceeded {"x-ratelimit-reset":"4102444800"}'),
      async () => {
        seen.push(skipsPoolMember(state, { connectionId: "b" }));
        return true;
      },
    );
    expect(switched).toBe(true);
    expect(seen).toEqual([false]);
    expect(runPool.recordOut).toHaveBeenCalledWith("a", MODEL, "exhausted", 4_102_444_800_000);
    // The next failure is judged on its own.
    expect(skipsPoolMember(state, { connectionId: "b" })).toBe(true);
  });

  it("rests a subscription whose usage window ran out until the window resets", async () => {
    vi.useFakeTimers({ now });
    try {
      const runPool = pool(["b"]);
      const state = { request: withRunModelPool(request(), runPool) };
      const switched = await switchAfterFailure(
        state,
        { id: MODEL, connectionId: "a" },
        failure("You have hit your ChatGPT usage limit (plus plan). Try again in ~90 min."),
        async () => true,
      );
      expect(switched).toBe(true);
      expect(runPool.recordOut).toHaveBeenCalledWith("a", MODEL, "exhausted", now + 90 * 60_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves on from a sign-in that must be made again, resting the whole connection", async () => {
    const runPool = pool(["b"]);
    const state = { request: withRunModelPool(request(), runPool) };
    await switchAfterFailure(
      state,
      { id: MODEL, connectionId: "a" },
      failure(OAUTH_RECONNECT_REQUIRED_ERROR),
      async () => true,
    );
    expect(runPool.recordOut).toHaveBeenCalledWith("a", MODEL, "rejected", undefined);
  });

  it("passes the pool over after a failure that clears on its own", async () => {
    const runPool = pool(["b"]);
    const state = { request: withRunModelPool(request(), runPool) };
    const seen: boolean[] = [];
    await switchAfterFailure(state, { id: MODEL, connectionId: "a" }, failure("503"), async () => {
      seen.push(skipsPoolMember(state, { connectionId: "b" }));
      return false;
    });
    expect(seen).toEqual([true]);
    expect(runPool.recordOut).not.toHaveBeenCalled();
    expect(skipsPoolMember(state, { connectionId: "z" })).toBe(false);
    expect(skipsPoolMember(state, {})).toBe(false);
  });

  it("goes back to a pool connection it passed over once the connection runs out", async () => {
    const runPool = pool(["b", "c"]);
    const state = { request: withRunModelPool(request(), runPool) };
    // A short failure passes both b and c over.
    await switchAfterFailure(state, { id: MODEL, connectionId: "a" }, failure("503"), async () => {
      for (const connectionId of ["b", "c"])
        expect(skipsPoolMember(state, { connectionId })).toBe(true);
      return false;
    });
    await switchAfterFailure(
      state,
      { id: MODEL, connectionId: "a" },
      failure("402 Insufficient credits"),
      async () => {
        for (const connectionId of ["b", "c"])
          expect(skipsPoolMember(state, { connectionId })).toBe(false);
        return true;
      },
    );
  });

  it("changes nothing for a run without a pool", async () => {
    const state = { request: withRunModelPool(request(), undefined) };
    const next = vi.fn(async () => true);
    expect(
      await switchAfterFailure(state, { id: MODEL }, failure("402 insufficient credits"), next),
    ).toBe(true);
    expect(next).toHaveBeenCalledOnce();
    expect(skipsPoolMember(state, { connectionId: "b" })).toBe(false);
  });

  it("moves on without a record for a failed call that names no connection", async () => {
    const runPool = pool(["b"]);
    const state = { request: withRunModelPool(request(), runPool) };
    await switchAfterFailure(
      state,
      { id: MODEL },
      failure("401 invalid_api_key"),
      async () => true,
    );
    expect(runPool.recordOut).not.toHaveBeenCalled();
  });
});

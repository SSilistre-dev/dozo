import { DatabaseSync } from "node:sqlite";
import { deferred } from "@rakazo/core/test-async";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MobileMe, MobileSnapshot, MobileSpaceNavigation } from "./api/mobile-types";
import type { LocalDbConnection, LocalDbParam } from "./cache/local-db";
import { localCacheDb } from "./cache/local-db";
import { dozoClearConversation } from "./dozo-chat-clear";
import { inboxCache } from "./inbox/inbox-cache";
import {
  clearAllCachedAccountInboxes,
  forgetCachedAccountInbox,
  writeCachedAccountInbox,
} from "./inbox/inbox-cache-disk";
import { preloadChats } from "./inbox/preload-chats";
import type { SavedChatsScope } from "./inbox/saved-chats";
import {
  clearSavedChats,
  forgetUnlistedThreads,
  primeSavedChatsScope,
  readSavedThread,
  writeSavedInbox,
  writeSavedThread,
} from "./inbox/saved-chats";
import { accountKey } from "./preferences/all-accounts";
import { notifyConversationCleared, onConversationCleared } from "./thread/conversation-cleared";

const session = vi.hoisted(() => ({
  server: "https://one.example.test",
  selected: "s",
  selectionEpoch: 1,
  brokenFiles: false,
  generation: 1,
  rpc: vi.fn(),
}));
vi.mock("./api/api", () => ({
  currentApiBase: () => session.server,
  selectedSpaceId: () => session.selected,
  currentSpaceSelectionGeneration: () => session.selectionEpoch,
  captureApiRequestContext: async (spaceId: string) => ({
    apiBase: session.server,
    sessionGeneration: session.generation,
    headers: { "x-rakazo-space-id": spaceId },
  }),
  rpc: session.rpc,
}));
vi.mock("./api/session", () => ({
  currentSessionGeneration: () => session.generation,
  loadSessionToken: async () => "fake",
  saveVerifiedScope: vi.fn(),
}));
vi.mock("./api/server-menu", () => ({}));
vi.mock("./api/server-sessions", () => ({}));
vi.mock("./auth/returning-user", () => ({}));
vi.mock("./artifacts/artifact-cache-session", () => ({ artifactCacheSession: async () => "ns" }));
vi.mock("./inbox/sections/use-collapsed-sections", () => ({}));
vi.mock("./preferences/activity-mode", () => ({}));
vi.mock("expo-file-system", () => ({
  Paths: { cache: "cache" },
  Directory: class {
    get exists() {
      return session.brokenFiles;
    }
    list() {
      throw new Error("cannot read files");
    }
    uri: string;
    constructor(...parts: string[]) {
      this.uri = parts.join("/");
    }
  },
  File: class {
    get exists() {
      return session.brokenFiles;
    }
    delete() {
      throw new Error("cannot remove file");
    }
  },
}));

const one = "https://one.example.test";
const two = "https://two.example.test";
const scope: SavedChatsScope = {
  namespace: "ns",
  apiBase: one,
  userId: "u",
  spaceId: "s",
  selectionId: "s",
  sessionGeneration: 1,
};
const nav = {
  current: { id: "s", bots: [], groups: [], botSections: [] },
  spaces: [{ id: "s", bots: [{ id: "b", conversationMode: "shared" }], groups: [] }],
} as unknown as MobileSpaceNavigation;
const me = { userId: "u", name: "Member", spaceId: "s" } as MobileMe;
function snapshot(threadId = "main", botId = "b"): MobileSnapshot {
  return {
    botId,
    threadId,
    messages: [],
    cursor: 1,
    run: null,
    olderCursor: null,
  } as unknown as MobileSnapshot;
}

let db: DatabaseSync;
let connection: LocalDbConnection;
beforeEach(() => {
  session.brokenFiles = false;
  Object.assign(session, { server: one, selected: "s", selectionEpoch: 1, generation: 1 });
  session.rpc.mockReset().mockResolvedValue({ chats: [] });
  db = new DatabaseSync(":memory:");
  connection = {
    execSync: (sql) => db.exec(sql),
    runSync: (sql, ...params) => db.prepare(sql).run(...params),
    getFirstSync: <T>(sql: string, ...params: LocalDbParam[]) =>
      (db.prepare(sql).get(...params) as T | undefined) ?? null,
    getAllSync: <T>(sql: string, ...params: LocalDbParam[]) =>
      db.prepare(sql).all(...params) as T[],
    withTransactionSync: (task) => {
      db.exec("BEGIN");
      try {
        task();
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  localCacheDb.setConnectionForTests(connection);
});
afterEach(() => {
  session.brokenFiles = false;
  clearSavedChats();
  clearAllCachedAccountInboxes();
  localCacheDb.setConnectionForTests(undefined);
  db.close();
});

const flush = () => localCacheDb.flushPendingWrites();
function rows() {
  return db
    .prepare("SELECT kind, cache_key, payload FROM cache_entries ORDER BY kind, cache_key")
    .all();
}
function saveAccount(name: string, savedAt = 1) {
  const key = accountKey(scope);
  const epoch = inboxCache.epoch(key);
  inboxCache.commitLive(key, epoch, {
    active: {
      apiBase: one,
      userId: "u",
      spaceId: "s",
      bots: [],
      groups: [],
      botSections: [],
      spaces: [],
      me: { ...me, name },
      savedAt,
    },
    parked: { id: "s", name, bots: [], groups: [], botSections: [], savedAt },
  });
  writeCachedAccountInbox(scope, epoch);
}
function saveAll(name: string, time = 1) {
  writeSavedThread(scope, "bot:b", snapshot(name));
  writeSavedInbox(scope, nav, { ...me, name });
  saveAccount(name, time);
  flush();
}

function rejectAccountWrites() {
  db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON cache_entries WHEN NEW.kind = 'inbox-account' BEGIN SELECT RAISE(ABORT, 'write failed'); END",
  );
}

it("retries the same updates after a rolled back batch, even with older rows still present", () => {
  saveAll("old");
  expect(rows()).toHaveLength(3);
  rejectAccountWrites();
  saveAll("fresh");
  expect(rows()).toHaveLength(3);
  expect(rows().every((row) => String(row.payload).includes("old"))).toBe(true);
  db.exec("DROP TRIGGER fail");
  saveAll("fresh", 2);
  expect(rows().filter((row) => String(row.payload).includes("fresh"))).toHaveLength(3);
  const before = db.prepare("SELECT total_changes() AS n").get();
  saveAll("fresh", 3);
  expect(db.prepare("SELECT total_changes() AS n").get()).toEqual(before);
});

it.each([false, true])(
  "saves an identical snapshot after eviction (intervening rollback: %s)",
  (rollback) => {
    saveAll("same");
    for (const kind of ["saved-thread", "saved-inbox", "inbox-account"]) {
      localCacheDb.set({
        scope: "other",
        kind,
        cacheKey: "other",
        payload: "{}",
        budget: { totalBytes: 4096, maxCount: 1 },
      });
    }
    flush();
    expect(rows().map((row) => row.cache_key)).toEqual(["other", "other", "other"]);
    if (rollback) {
      rejectAccountWrites();
      saveAll("same", 2);
      expect(rows().map((row) => row.cache_key)).toEqual(["other", "other", "other"]);
      db.exec("DROP TRIGGER fail");
    }
    saveAll("same", 3);
    expect(rows().filter((row) => String(row.payload).includes("same"))).toHaveLength(3);
  },
);

it("repairs a truncated inbox even if the in-memory fingerprint has not changed", () => {
  saveAccount("Recovered");
  flush();
  db.exec("UPDATE cache_entries SET payload = '{' WHERE kind = 'inbox-account'");
  saveAccount("Recovered", 2);
  flush();
  expect(JSON.parse(String(rows()[0]!.payload)).active.me.name).toBe("Recovered");
});

it("clears only verifiable server matches when a legacy scope is malformed", () => {
  writeSavedThread(scope, "bot:b", snapshot("unknown"));
  flush();
  db.exec("UPDATE cache_entries SET scope = 'legacy' WHERE kind = 'saved-thread'");
  writeSavedThread(scope, "bot:b", snapshot("current"));
  flush();
  expect(rows()).toHaveLength(2);
  notifyConversationCleared("b");
  expect(rows()).toHaveLength(1);
  expect(rows()[0]!.payload).toContain("unknown");
});

it("retries a discarded write after returning to the verified space", () => {
  writeSavedThread(scope, "bot:b", snapshot());
  session.selected = "other";
  flush();
  expect(rows()).toHaveLength(0);
  session.selected = "s";
  writeSavedThread(scope, "bot:b", snapshot());
  flush();
  expect(rows().map((row) => row.cache_key)).toEqual(["bot:b"]);
});

it("never replays a pending snapshot after account removal or a global clear", () => {
  saveAccount("private");
  forgetCachedAccountInbox(one, "u");
  writeSavedThread(scope, "bot:b", snapshot());
  clearSavedChats();
  flush();
  expect(rows()).toEqual([]);
  expect(readSavedThread(scope, "bot:b")).toBeNull();
});

it("keeps only extra chats the Space still lists, including a snoozed chat", async () => {
  session.rpc.mockResolvedValue({
    chats: [
      { id: "open", botId: "b", snoozedUntil: "2099-01-01T00:00:00Z" },
      { id: "archived", botId: "b", archivedAt: "2026-01-01" },
      { id: "hidden", botId: "other" },
    ],
  });
  for (const id of ["open", "gone", "hidden", "archived"])
    writeSavedThread(scope, `chat:${id}`, snapshot(id));
  flush();
  writeSavedThread(scope, "chat:pending", snapshot("pending"));
  await forgetUnlistedThreads(scope, nav.spaces);
  flush();
  expect(rows().map((row) => row.cache_key)).toEqual(["chat:open"]);
  expect(readSavedThread(scope, "chat:gone")).toBeNull();
  expect(readSavedThread(scope, "chat:open")?.threadId).toBe("open");
  session.rpc.mockResolvedValue({ chats: [] });
  await forgetUnlistedThreads(scope, nav.spaces);
  expect(readSavedThread(scope, "chat:open")).toBeNull();
  expect(rows()).toEqual([]);
});

it("does not clear matching bot ids on a different server", () => {
  session.server = two;
  const other = { ...scope, apiBase: two };
  writeSavedThread(other, "bot:b", snapshot("remote"));
  flush();
  session.server = one;
  writeSavedThread(scope, "bot:b", snapshot());
  notifyConversationCleared("b");
  flush();
  expect(readSavedThread(scope, "bot:b")).toBeNull();
  session.server = two;
  expect(rows().map((row) => row.cache_key)).toEqual(["bot:b"]);
  expect(readSavedThread(other, "bot:b")?.threadId).toBe("remote");
});

it("can save identical account data after a pending write lost its epoch", () => {
  saveAccount("repeat");
  inboxCache.forgetAccount(one, "u");
  flush();
  expect(rows()).toEqual([]);
  saveAccount("repeat", 2);
  flush();
  expect(rows().map((row) => row.cache_key)).toEqual(["u"]);
});

it("checks the saved chat's Space without switching to it, and makes no read for ordinary threads", async () => {
  const sibling = { ...scope, spaceId: "other" };
  const spaces = nav.spaces.map((space) => ({ ...space, id: "other" }));
  writeSavedThread(sibling, "bot:b", snapshot());
  await forgetUnlistedThreads(scope, spaces);
  expect(session.rpc).not.toHaveBeenCalled();
  writeSavedThread(sibling, "chat:open", snapshot("open"));
  session.rpc.mockResolvedValue({ chats: [{ id: "open", botId: "b" }] });
  await forgetUnlistedThreads(scope, spaces);
  expect(session.rpc).toHaveBeenCalledExactlyOnceWith(
    "dozoChats/list",
    {},
    {
      requestContext: expect.objectContaining({ headers: { "x-rakazo-space-id": "other" } }),
      skipSpaceAuthRecovery: true,
    },
  );
  expect(readSavedThread(sibling, "chat:open")?.threadId).toBe("open");
});

it("keeps only visible shared bots' copies offline and drops them on an explicit refusal", async () => {
  writeSavedThread(scope, "chat:open", snapshot("open"));
  writeSavedThread(scope, "chat:lost", snapshot("lost", "other"));
  flush();
  session.rpc.mockRejectedValueOnce(Object.assign(new Error("offline"), { status: 503 }));
  await forgetUnlistedThreads(scope, nav.spaces);
  expect(rows().map((row) => row.cache_key)).toEqual(["chat:open"]);
  expect(session.rpc).toHaveBeenCalledExactlyOnceWith(
    "dozoChats/list",
    {},
    {
      requestContext: expect.objectContaining({
        apiBase: one,
        headers: { "x-rakazo-space-id": "s" },
      }),
      skipSpaceAuthRecovery: true,
    },
  );
  session.rpc.mockRejectedValueOnce(Object.assign(new Error("forbidden"), { status: 403 }));
  await forgetUnlistedThreads(scope, nav.spaces);
  expect(rows()).toHaveLength(0);
  expect(readSavedThread(scope, "chat:open")).toBeNull();
  writeSavedThread(scope, "chat:open", snapshot("open"));
  session.rpc.mockRejectedValueOnce(new Error("offline"));
  await forgetUnlistedThreads(
    scope,
    nav.spaces.map((space) => ({
      ...space,
      bots: space.bots.map((bot) => ({ ...bot, conversationMode: "private" as const })),
    })),
  );
  flush();
  expect(rows()).toHaveLength(0);
  expect(readSavedThread(scope, "chat:open")).toBeNull();
});

it.each(["session", "selection", "reselection", "clear", "newer read"])(
  "ignores a late chat listing after a %s change",
  async (change) => {
    writeSavedThread(scope, "chat:open", snapshot("open"));
    flush();
    const response = deferred<{ chats: [] }>();
    session.rpc.mockReturnValueOnce(response.promise);
    const old = forgetUnlistedThreads(scope, nav.spaces);
    await vi.waitFor(() => expect(session.rpc).toHaveBeenCalledTimes(1));
    if (change === "session") session.generation++;
    if (change === "selection") session.selected = "other";
    if (change === "reselection") session.selectionEpoch += 2;
    if (change === "clear") {
      clearSavedChats();
      writeSavedThread(scope, "chat:open", snapshot("open"));
      flush();
    }
    if (change === "newer read") {
      session.rpc.mockResolvedValueOnce({ chats: [{ id: "open", botId: "b" }] });
      await forgetUnlistedThreads(scope, nav.spaces);
    }
    response.resolve({ chats: [] });
    await old;
    expect(rows().map((row) => row.cache_key)).toEqual(["chat:open"]);
  },
);

it("clears only the original server even if the selected server changes during the request", async () => {
  writeSavedThread(scope, "bot:b", snapshot("old"));
  flush();
  writeSavedThread({ ...scope, namespace: "also" }, "bot:b", snapshot("other-account"));
  const response = deferred();
  const listen = vi.fn();
  const unsubscribe = onConversationCleared(listen);
  try {
    const request = dozoClearConversation("b", () => response.promise);
    session.server = two;
    const other = { ...scope, apiBase: two };
    writeSavedThread(other, "bot:b", snapshot("remote"));
    response.resolve();
    await request;
    flush();
    expect(listen).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.payload).toContain("remote");
    expect(readSavedThread(other, "bot:b")?.threadId).toBe("remote");
    const send = vi.fn().mockRejectedValueOnce(new Error("denied")).mockResolvedValueOnce({});
    await expect(dozoClearConversation("b", send)).rejects.toThrow("denied");
    expect(rows()).toHaveLength(1);
    expect(listen).not.toHaveBeenCalled();
    await dozoClearConversation("b", send);
    expect(send).toHaveBeenCalledTimes(2);
    expect(listen).toHaveBeenCalledExactlyOnceWith("b");
    expect(rows()).toHaveLength(0);
    expect(readSavedThread(other, "bot:b")).toBeNull();
  } finally {
    unsubscribe();
  }
});

it("finds both committed and queued extra chats outside the warm memory cache", async () => {
  writeSavedThread(scope, "chat:stored", snapshot("stored"));
  flush();
  writeSavedThread(scope, "chat:queued", snapshot("queued"));
  for (let i = 0; i < 25; i++) {
    const botId = `other-${i}`;
    writeSavedThread(scope, `bot:${botId}`, snapshot(`main-${i}`, botId));
  }
  session.rpc.mockResolvedValue({
    chats: [
      { id: "stored", botId: "b" },
      { id: "queued", botId: "b" },
    ],
  });
  await forgetUnlistedThreads(scope, nav.spaces);
  flush();
  expect(rows().map((row) => row.cache_key)).toEqual(["chat:queued", "chat:stored"]);
  expect(readSavedThread(scope, "chat:stored")?.threadId).toBe("stored");
  expect(readSavedThread(scope, "chat:queued")?.threadId).toBe("queued");
});

it("prunes ordinary rows immediately and leaves chats added after the listing started alone", async () => {
  writeSavedThread(scope, "bot:gone", snapshot("main", "gone"));
  writeSavedThread(scope, "bot:b", snapshot());
  writeSavedThread(scope, "chat:old", snapshot("old"));
  flush();
  const response = deferred<{ chats: [] }>();
  session.rpc.mockReturnValueOnce(response.promise);
  const pending = forgetUnlistedThreads(scope, nav.spaces);
  expect(rows().map((row) => row.cache_key)).toEqual(["bot:b", "chat:old"]);
  writeSavedThread(scope, "chat:new", snapshot("new"));
  response.resolve({ chats: [] });
  await pending;
  flush();
  expect(rows().map((row) => row.cache_key)).toEqual(["bot:b", "chat:new"]);
  expect(readSavedThread(scope, "chat:old")).toBeNull();
  expect(readSavedThread(scope, "chat:new")?.threadId).toBe("new");
});

it("still drops revoked SQLite and memory entries if the fallback folder is unreadable", async () => {
  writeSavedThread(scope, "chat:one", snapshot("one"));
  writeSavedThread(scope, "chat:two", snapshot("two"));
  writeSavedThread(scope, "bot:gone", snapshot("main", "gone"));
  flush();
  session.brokenFiles = true;
  await forgetUnlistedThreads(scope, nav.spaces);
  expect(rows()).toHaveLength(0);
  session.brokenFiles = false;
  expect(readSavedThread(scope, "chat:two")).toBeNull();
});

it.each(["rollback", "eviction", "foreground"])(
  "saves the next inbox update after %s invalidates the previous watermark",
  async (mode) => {
    const id = `warm-${mode}`;
    const target = `bot:${id}`;
    const preload = (revision: string) => preloadChats([{ botId: id, revision }], (run) => run());
    await primeSavedChatsScope(scope);
    const first = snapshot("thread", id);
    if (mode === "rollback")
      db.exec(
        "CREATE TRIGGER rejectWrites BEFORE INSERT ON cache_entries BEGIN SELECT RAISE(ABORT, 'disk full'); END",
      );
    session.rpc.mockResolvedValueOnce(first);
    await preload("first");
    flush();
    if (mode === "rollback") db.exec("DROP TRIGGER rejectWrites");
    if (mode === "eviction")
      db.prepare("DELETE FROM cache_entries WHERE cache_key = ?").run(target);
    if (mode === "foreground") writeSavedThread(scope, target, { ...first, cursor: 2 });

    // Age this chat out of the small in-memory window so the next read sees SQLite.
    for (let i = 0; i < 25; i++) {
      const other = `other-${i}`;
      writeSavedThread(scope, `bot:${other}`, snapshot(other, other));
    }
    flush();
    expect(readSavedThread(scope, target)?.cursor).toBe(mode === "foreground" ? 2 : undefined);
    session.rpc.mockResolvedValueOnce({ ...first, cursor: 3 });
    await preload("new");
    flush();
    const saved = rows().find((row) => row.cache_key === target);
    expect(saved && JSON.parse(String(saved.payload)).snapshot.cursor).toBe(3);
  },
);

it.each(["working storage", "unavailable storage"])(
  "drops a revoked preload with %s and saves it again after a new grant",
  async (disk) => {
    const botId = disk === "working storage" ? "online" : "retry";
    const bot = { ...nav.spaces[0]!.bots[0]!, id: botId };
    await primeSavedChatsScope(scope);
    const started = deferred<void>();
    const response = deferred<MobileSnapshot>();
    session.rpc.mockImplementationOnce(() => {
      started.resolve();
      return response.promise;
    });
    const preload = () => preloadChats([{ botId, revision: "first" }], (run) => run());
    const first = preload();
    await started.promise;
    if (disk === "unavailable storage") {
      session.brokenFiles = true;
      localCacheDb.setConnectionForTests(null);
    }
    await forgetUnlistedThreads(scope, [{ id: "s", bots: [], groups: [] }]);
    if (disk === "unavailable storage") {
      session.brokenFiles = false;
      localCacheDb.setConnectionForTests(connection);
    }
    response.resolve(snapshot("main", botId));
    await first;
    flush();
    expect(rows()).toHaveLength(0);
    expect(readSavedThread(scope, `bot:${botId}`)).toBeNull();
    await forgetUnlistedThreads(scope, [{ id: "s", bots: [bot], groups: [] }]);
    session.rpc.mockResolvedValueOnce(snapshot("main", botId));
    await preload();
    flush();
    expect(rows().map((row) => row.cache_key)).toEqual([`bot:${botId}`]);
  },
);

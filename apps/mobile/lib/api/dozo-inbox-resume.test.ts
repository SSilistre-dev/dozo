import { DatabaseSync } from "node:sqlite";
import * as SecureStore from "expo-secure-store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LocalDbParam } from "../cache/local-db";
import { localCacheDb } from "../cache/local-db";
import { prepareDozoInboxResume } from "../dozo-inbox-resume";
import { inboxCache, registerInboxCacheDiskAdapter } from "../inbox/inbox-cache";
import {
  clearAllCachedAccountInboxes,
  currentActiveInboxBootstrap,
  forgetCachedAccountInbox,
  forgetCachedServerInboxes,
  hydrateParkedAccountInbox,
  preloadStartupInbox,
  writeCachedAccountInbox,
} from "../inbox/inbox-cache-disk";
import { accountKey, allAccounts } from "../preferences/all-accounts";
import { currentApiBase, rpc, selectedSpaceId, setCachedApiBase, setSelectedSpace } from "./api";
import { forgetSavedServer, loadApiBase, saveApiBase, switchAccount } from "./api-server";
import { mockSecureStore, rpcErrorResponse } from "./api-test-helpers";
import { defaultApiBase } from "./endpoint";
import { recordSavedServer, removeSavedServer } from "./saved-servers";
import {
  currentSessionAccount,
  forgetServerSession,
  invalidateAccountCache,
  loadParkedAccounts,
  noteSessionAccount,
  parkedAccounts,
  registerAccountCacheInvalidator,
  saveServerSession,
} from "./server-sessions";
import {
  currentReadySessionGeneration,
  currentSessionGeneration,
  loadSessionToken,
  restoreSessionToken,
  saveVerifiedScope,
  subscribeSessionGeneration,
} from "./session";

vi.mock("../settings/ai-consent", () => ({ promptAiConsent: vi.fn() }));
vi.mock("../notifications/live-notifications", () => ({
  resumeLiveNotifications: async () => undefined,
  stopLiveNotifications: async () => undefined,
}));
vi.mock("./network-cache", () => ({ clearNetworkCache: () => undefined }));
vi.mock("expo-file-system", () => ({
  Paths: { cache: "cache" },
  Directory: class {
    exists = false;
    create() {}
  },
  File: class {
    exists = false;
  },
}));

const one = "https://one.example.test",
  two = "https://two.example.test";
let db: DatabaseSync;
let unregister: () => void;

let userId: string;
// Each case starts with an account never seen by the process, without discarding revocation markers.
let index = 0;
let store: Map<string, string>;
const account = (apiBase = two) => ({ apiBase, userId });
const key = () => accountKey(account());
const spaceId = "shared-space";
const active = (apiBase: string, name: string) => ({
  apiBase,
  userId,
  spaceId,
  me: { userId, spaceId, name },
  bots: [{ id: "same-id", name, spaceId }],
  groups: [],
  botSections: [],
  spaces: [],
  savedAt: 1,
});
function seed(apiBase: string, payload: object) {
  const data = JSON.stringify({ key: accountKey(account(apiBase)), ...payload });
  localCacheDb.set({
    scope: apiBase,
    kind: "inbox-account",
    cacheKey: userId,
    payload: data,
    budget: { totalBytes: 10_000, maxCount: 10 },
  });
  localCacheDb.flushPendingWrites();
}
beforeEach(async () => {
  store = new Map();
  mockSecureStore(store);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).startsWith(two)) throw new TypeError("offline");
      return new Response("{}");
    }),
  );
  db = new DatabaseSync(":memory:");
  localCacheDb.setConnectionForTests({
    execSync: (sql) => db.exec(sql),
    runSync: (sql, ...args) => db.prepare(sql).run(...args),
    getFirstSync: <T>(sql: string, ...args: LocalDbParam[]) =>
      (db.prepare(sql).get(...args) as T | undefined) ?? null,
    getAllSync: <T>(sql: string, ...args: LocalDbParam[]) => db.prepare(sql).all(...args) as T[],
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
  });
  registerInboxCacheDiskAdapter({
    writeAccount: writeCachedAccountInbox,
    hydrateParked: hydrateParkedAccountInbox,
  });

  unregister = registerAccountCacheInvalidator({
    forgetAccount: forgetCachedAccountInbox,
    forgetServer: forgetCachedServerInboxes,
    clearAll: clearAllCachedAccountInboxes,
  });
  userId = `member-${++index}`;
  store.set("rakazo.api_base", one);
  store.set("rakazo.space_id", spaceId);
  await restoreSessionToken("one-token");
  await loadApiBase();
  noteSessionAccount(currentSessionGeneration(), one, { userId, email: "a@example.test" });
  await recordSavedServer(two, {});
  await saveServerSession(
    two,
    {},
    { token: "two-token", spaceId, organizationSpaces: {} },
    { userId, email: "b@example.test" },
  );
  await saveVerifiedScope(currentSessionGeneration(), {
    apiBase: one,
    userId,
    spaceId,
    selectionId: spaceId,
  });
  seed(one, { active: active(one, "A") });
  seed(two, { active: active(two, "B") });
  await preloadStartupInbox();
});
afterEach(() => {
  unregister();
  registerInboxCacheDiskAdapter(null);
  clearAllCachedAccountInboxes();
  localCacheDb.setConnectionForTests(undefined);
  db.close();
  vi.unstubAllGlobals();
});

it("bootstraps only the selected saved account at its first ready event after cold startup", async () => {
  expect(allAccounts.get()).toBe(false);
  expect(currentActiveInboxBootstrap()?.me.name).toBe("A");
  const get = vi.spyOn(localCacheDb, "get");
  const kept = keptKey();
  expect(inboxCache.get(key()).source).toBe("empty");
  const seen: (string[] | undefined)[] = [];
  const unsubscribe = subscribeSessionGeneration(() => {
    if (currentApiBase() === two && currentReadySessionGeneration() === currentSessionGeneration())
      seen.push(currentActiveInboxBootstrap()?.bots.map((bot) => bot.name));
  });
  try {
    expect(await saveApiBase(two)).toMatchObject({ ok: true });
  } finally {
    unsubscribe();
  }
  expect(currentSessionAccount(two)?.userId).toBe(userId);
  expect(selectedSpaceId()).toBe(spaceId);
  expect(await loadSessionToken()).toBe("two-token");
  expect(parkedAccounts().some((entry) => entry.apiBase === two)).toBe(false);
  expect(seen).toEqual([["B"]]);
  expect(currentActiveInboxBootstrap()?.me.name).toBe("B");
  expect(get).toHaveBeenCalledExactlyOnceWith(two, "inbox-account", userId);
  expect(
    vi.mocked(SecureStore.getItemAsync).mock.calls.filter(([key]) => key === kept),
  ).toHaveLength(1);
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith(two))).toBe(false);
});

it("recognizes the built-in server, which has no separate saved-server entry", async () => {
  const apiBase = defaultApiBase();
  await saveServerSession(
    apiBase,
    {},
    { token: "built-in", spaceId, organizationSpaces: {} },
    { userId, email: "default@example.test" },
  );
  seed(apiBase, { active: active(apiBase, "Default") });
  await saveApiBase(apiBase);
  expect(currentActiveInboxBootstrap()?.me.name).toBe("Default");
});

function keptKey() {
  return [...store.entries()].find(
    ([name, value]) => name.startsWith("rakazo.server_session.") && value.includes("two-token"),
  )![0];
}

it("opens a matching parked-only copy and drops it when the resumed session is rejected", async () => {
  const { bots, groups, botSections, savedAt } = active(two, "B");
  seed(two, { parked: { id: spaceId, name: "Workspace", bots, groups, botSections, savedAt } });
  await switchAccount({ apiBase: two, headers: {} }, userId);
  expect(currentActiveInboxBootstrap()?.bots[0]?.name).toBe("B");
  await expect(rpc("me")).rejects.toThrow("offline");
  expect(currentActiveInboxBootstrap()?.bots[0]?.name).toBe("B");
  vi.mocked(fetch)
    .mockClear()
    .mockImplementation(async () => rpcErrorResponse(401, "UNAUTHORIZED", "invalid session"));
  await expect(rpc("me")).rejects.toThrow("invalid session");
  expect(
    vi
      .mocked(fetch)
      .mock.calls.map(([, init]) => new Headers(init?.headers).get("x-rakazo-space-id")),
  ).toEqual([spaceId, null]);
  expect(currentActiveInboxBootstrap()).toBeNull();
  expect(inboxCache.get(key()).source).toBe("empty");
  expect(localCacheDb.get(two, "inbox-account", userId)).toBeNull();
  expect(localCacheDb.get(one, "inbox-account", userId)).not.toBeNull();
});

it.each(["hydrate", "commitLive"] as const)(
  "keeps an existing %s result without reading disk",
  async (method) => {
    const entry = { ...active(two, "Newer"), bots: [] };
    inboxCache[method](key(), inboxCache.epoch(key()), { active: entry });
    const read = vi.spyOn(localCacheDb, "get");
    await saveApiBase(two);
    expect(currentActiveInboxBootstrap()?.me.name).toBe("Newer");
    expect(read).not.toHaveBeenCalled();
  },
);

it.each([
  ["an unexpected server", { apiBase: one }],
  ["another account", { userId: "other" }],
  ["another Space", { spaceId: "other" }],
  ["a mismatched member", { me: { userId: "other", spaceId } }],
  ["a mismatched selection", { me: { spaceId: "other" } }],
  ["an unrelated bot", { bots: [{ id: "other", spaceId: "other" }] }],
  ["an unrelated group", { groups: [{ id: "other", spaceId: "other" }] }],
] as const)("ignores a disk snapshot with %s", async (_why, patch) => {
  seed(two, {
    active: {
      ...active(two, "B"),
      ...patch,
      ...("me" in patch ? { me: { ...active(two, "B").me, ...patch.me } } : {}),
    },
  });
  await saveApiBase(two);
  expect(inboxCache.get(key()).source).toBe("empty");
  expect(currentActiveInboxBootstrap()).toBeNull();
});

it.each([
  "no token",
  "no space",
  "unlisted",
  "replaced",
  "dropped server",
  "missing session",
  "wrong account",
  "wrong endpoint",
  "unreadable",
] as const)("does not hydrate an ambiguous saved account: %s", async (kind) => {
  const target = keptKey();
  if (kind === "missing session") store.delete(target);
  if (kind === "wrong account" || kind === "wrong endpoint") {
    const patch = kind === "wrong account" ? { userId: "other" } : { apiBase: one };
    store.set(target, JSON.stringify({ ...JSON.parse(store.get(target)!), ...patch }));
  }
  if (kind === "unreadable")
    vi.mocked(SecureStore.getItemAsync).mockImplementation(async (name) => {
      if (name === target) throw new Error("store locked");
      return store.get(name) ?? null;
    });
  if (kind === "no token" || kind === "no space") {
    const patch = kind === "no token" ? { token: "" } : { spaceId: "" };
    store.set(target, JSON.stringify({ ...JSON.parse(store.get(target)!), ...patch }));
  }
  if (kind === "unlisted") {
    store.delete("rakazo.parked_accounts");
    await loadParkedAccounts();
  }
  if (kind === "dropped server") await removeSavedServer(two);
  if (kind === "replaced") {
    vi.mocked(SecureStore.getItemAsync).mockImplementation(async (name) => {
      const value = store.get(name) ?? null;
      if (name === target)
        await saveServerSession(
          two,
          {},
          { token: "replacement", spaceId, organizationSpaces: {} },
          { userId, email: "b@example.test" },
        );
      return value;
    });
  }
  const read = vi.spyOn(localCacheDb, "get");
  await switchAccount({ apiBase: two, headers: {} }, userId);
  expect(read).not.toHaveBeenCalled();
  expect(currentActiveInboxBootstrap()).toBeNull();
});

it.each([
  "account evicted",
  "server removed",
  "server replaced",
  "identity changed",
  "space changed twice",
  "endpoint changed",
  "superseded",
  "memory only",
  "revoked",
] as const)("keeps the cold snapshot private when the restore is %s", async (kind) => {
  let during: unknown;
  let replacement: Promise<boolean> | undefined;
  const read = vi.spyOn(localCacheDb, "get");
  vi.mocked(SecureStore.setItemAsync).mockImplementation(async (name, value) => {
    if (name === "rakazo.session_token" && value === "two-token") {
      during = currentActiveInboxBootstrap();
      if (kind === "account evicted") await forgetServerSession(two, userId);
      if (kind === "server removed") await forgetSavedServer(two);
      if (kind === "server replaced") {
        await removeSavedServer(two);
        await recordSavedServer(two, {});
      }
      if (kind === "identity changed")
        noteSessionAccount(currentSessionGeneration(), two, {
          userId: "other",
          email: "other@example.test",
        });
      if (kind === "space changed twice") {
        setSelectedSpace("different");
        setSelectedSpace(spaceId);
      }
      if (kind === "endpoint changed") setCachedApiBase(one);
      if (kind === "superseded") {
        replacement = restoreSessionToken("replacement");
        noteSessionAccount(currentSessionGeneration(), two, { userId, email: "b@example.test" });
      }
      if (kind === "memory only") throw new Error("unavailable");
      if (kind === "revoked") {
        db.exec(
          "CREATE TRIGGER locked BEFORE DELETE ON cache_entries BEGIN SELECT RAISE(ABORT,'disk unavailable'); END",
        );
        invalidateAccountCache(two, userId);
      }
    }
    store.set(name, value);
  });
  await saveApiBase(two);
  await replacement;
  expect(during).toBeNull();
  expect(read).not.toHaveBeenCalled();
  expect(inboxCache.get(key()).source).toBe("empty");
  expect(currentActiveInboxBootstrap()).toBeNull();
  if (kind === "revoked") expect(localCacheDb.get(two, "inbox-account", userId)).not.toBeNull();
});

it.each(["other space", "other bot", "other group"])(
  "rejects a parked snapshot from %s",
  async (kind) => {
    const { bots, groups, botSections, savedAt } = active(two, "B");
    const item = { id: "another", spaceId: "unrelated" };
    seed(two, {
      parked: {
        id: kind === "other space" ? "wrong" : spaceId,
        name: "Workspace",
        bots: kind === "other bot" ? [item] : bots,
        groups: kind === "other group" ? [item] : groups,
        botSections,
        savedAt,
      },
    });
    await saveApiBase(two);
    expect(inboxCache.get(key()).source).toBe("empty");
  },
);

it.each(["session", "Space"])(
  "rejects a changed %s during the saved session read",
  async (kind) => {
    const target = keptKey();
    vi.mocked(SecureStore.getItemAsync).mockImplementation(async (name) => {
      const value = store.get(name) ?? null;
      if (name === target) {
        if (kind === "session") await restoreSessionToken("");
        else setSelectedSpace("another");
      }
      return value;
    });
    const read = vi.spyOn(localCacheDb, "get");
    await saveApiBase(two);
    expect(read).not.toHaveBeenCalled();
    expect(currentActiveInboxBootstrap()).toBeNull();
  },
);

it("keeps a saved inbox closed when the restored session selects a different Space", async () => {
  setCachedApiBase(two);
  const resume = prepareDozoInboxResume(two, userId);
  expect(resume).toBeDefined();
  resume!(userId, spaceId);
  setSelectedSpace("different");
  const restored = restoreSessionToken("two-token");
  noteSessionAccount(currentSessionGeneration(), two, { userId, email: "b@example.test" });
  await restored;
  expect(currentSessionAccount(two)?.userId).toBe(userId);
  expect(selectedSpaceId()).toBe("different");
  expect(inboxCache.get(key()).source).toBe("empty");
});

it("does not treat an anonymous legacy server token as the listed account", async () => {
  await saveServerSession(two, {}, { token: "anonymous-token", spaceId, organizationSpaces: {} });
  const read = vi.spyOn(localCacheDb, "get");
  await saveApiBase(two);
  expect(await loadSessionToken()).toBe("anonymous-token");
  expect(read).not.toHaveBeenCalled();
  expect(currentActiveInboxBootstrap()).toBeNull();
});

import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { LocalDbConnection, LocalDbParam } from "./cache/local-db";
import { createLocalCacheDb, initializeLocalCacheSchema, openExpoSqlite } from "./cache/local-db";

// Real files: the old build's default directory and the cache directory of today.
let home: string;
let oldDirectory: string;
let cacheDirectory: string;
let connections: DatabaseSync[];
let undeletable: boolean;

function connect(path: string): LocalDbConnection {
  const raw = new DatabaseSync(path);
  connections.push(raw);
  return {
    execSync: (source) => raw.exec(source),
    runSync: (source, ...params: LocalDbParam[]) => raw.prepare(source).run(...params),
    getFirstSync: <T>(source: string, ...params: LocalDbParam[]) =>
      (raw.prepare(source).get(...params) as T | undefined) ?? null,
    getAllSync: <T>(source: string, ...params: LocalDbParam[]) =>
      raw.prepare(source).all(...params) as T[],
    withTransactionSync(task) {
      raw.exec("BEGIN");
      task();
      raw.exec("COMMIT");
    },
  };
}
function closeAll() {
  for (const raw of connections.splice(0)) raw.close();
}

/** Writes land at once instead of when the screen is idle. */
const scheduleIdle = (run: () => void) => {
  run();
  return () => {};
};
/** One start of the app: expo-sqlite's open and delete, and the store on top of them. */
function start({ named = true } = {}) {
  const store = createLocalCacheDb({
    scheduleIdle,
    openDb: () =>
      openExpoSqlite({
        cacheDirectory,
        sqlite: {
          defaultDatabaseDirectory: named ? oldDirectory : undefined,
          openDatabaseSync: (name, _options, directory) => connect(join(directory!, name)),
          deleteDatabaseSync(name, directory = oldDirectory) {
            const path = join(directory, name);
            if (undeletable || !existsSync(path)) throw new Error("Unable to delete database");
            for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
          },
        },
      }),
  });
  expect(store.isAvailable()).toBe(true);
  return store;
}
type Store = ReturnType<typeof start>;
const budget = { totalBytes: 1_000_000, maxCount: 100 };
function save(store: Store, scope: string, payload: string) {
  store.set({ scope, kind: "saved-thread", cacheKey: "bot:scout", payload, budget });
}
const saved = (store: Store, scope: string) =>
  store.get(scope, "saved-thread", "bot:scout")?.payload;

/** The old file is gone and nothing holds it open. */
function expectOldFileGone() {
  expect(readdirSync(oldDirectory)).toEqual([]);
  expect(connections.at(-1)!.prepare("PRAGMA database_list").all()).toHaveLength(1);
}

/** The file an earlier build left, with its last writes still in the write-ahead log. */
function oldBuildSaved(scope: string, payload: string) {
  const running = join(home, "running");
  mkdirSync(running);
  const db = connect(join(running, "rakazo-cache-v1.db"));
  initializeLocalCacheSchema(db);
  save(createLocalCacheDb({ scheduleIdle, openDb: () => db }), scope, payload);
  cpSync(running, oldDirectory, { recursive: true });
  closeAll();
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "dozo-offline-copy-"));
  oldDirectory = join(home, "documents");
  cacheDirectory = join(home, "cache");
  mkdirSync(oldDirectory);
  mkdirSync(cacheDirectory);
  connections = [];
  undeletable = false;
});
afterEach(() => {
  closeAll();
  rmSync(home, { recursive: true, force: true });
});

it("keeps the saved chats over the update, for the same account only, and removes the old file", () => {
  oldBuildSaved("account-a", "hello");
  const store = start();
  expect(saved(store, "account-a")).toBe("hello");
  expect(saved(store, "account-b")).toBeUndefined();
  expectOldFileGone();
  closeAll();
  expect(saved(start(), "account-a")).toBe("hello");
});

it("leaves a copy that already has entries alone and still removes the old file", () => {
  const earlier = start();
  save(earlier, "account-a", "newer");
  connections[0]!.exec("PRAGMA user_version = 0");
  closeAll();
  oldBuildSaved("account-b", "older");
  const store = start();
  expect(saved(store, "account-a")).toBe("newer");
  expect(saved(store, "account-b")).toBeUndefined();
  expectOldFileGone();
});

it("never brings back what a sign-out cleared, even when the old file could not be deleted", () => {
  oldBuildSaved("account-a", "hello");
  undeletable = true;
  const store = start();
  expect(saved(store, "account-a")).toBe("hello");
  store.clearKinds(["saved-thread"]);
  closeAll();
  expect(saved(start(), "account-a")).toBeUndefined();
});

it.each<[string, () => void]>([
  ["damaged", () => writeFileSync(join(oldDirectory, "rakazo-cache-v1.db"), "not a database")],
  [
    "from another layout",
    () => {
      connect(join(oldDirectory, "rakazo-cache-v1.db")).execSync("CREATE TABLE other (id INTEGER)");
      closeAll();
    },
  ],
  ["missing", () => {}],
])(
  "starts with an empty copy when the old file is %s, and leaves none behind",
  (_name, prepare) => {
    prepare();
    const store = start();
    expect(saved(store, "account-a")).toBeUndefined();
    expectOldFileGone();
    save(store, "account-a", "from the server");
    expect(saved(store, "account-a")).toBe("from the server");
  },
);

it("only removes the old file where expo-sqlite names no default directory", () => {
  oldBuildSaved("account-a", "hello");
  expect(saved(start({ named: false }), "account-a")).toBeUndefined();
  expectOldFileGone();
});

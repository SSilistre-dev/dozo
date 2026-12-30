import type { AppBootstrap, Bot, ThreadSnapshot } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { afterEach, expect, it, vi } from "vitest";
import type { CachedRecord, LocalCacheBackend } from "../../lib/cache/local-cache";
import { createLocalCache, localCache } from "../../lib/cache/local-cache";
import { prefetchThread } from "../../lib/chat/preload-chats";
import { queryClient, spaceQueries, spaceSeedKey } from "../../lib/query/query";
import type { RpcClient } from "../../lib/query/rpc";
import { dozoForgetBot } from "./dozo-forget-bot";

const deleted = { id: "gone", spaceId: "s" };
const kept = { id: "kept", spaceId: "s" };
const key = (procedure: string, input: object, space = "s", user = "u") => [
  [`user:${user}`, `space:${space}`, ...procedure.split(".")],
  { input, type: "query" },
];

function visit(open: ThreadSnapshot | null) {
  let roster = [deleted, kept] as Bot[];
  const snapshotRef = { current: open };
  const thread = {
    snapshotRef,
    resetHistory: vi.fn(),
    commitSnapshot: vi.fn((next: ThreadSnapshot | null) => {
      snapshotRef.current = next;
    }),
  };
  const forget = () =>
    dozoForgetBot(deleted, {
      userId: "u",
      thread,
      setBots: (next) => {
        roster = typeof next === "function" ? next(roster) : next;
      },
    });
  return { thread, forget, roster: () => roster };
}

afterEach(() => {
  queryClient.clear();
  vi.restoreAllMocks();
});

it("drops just the deleted bot's reads, including all its extra conversations", async () => {
  const target = { chatBotId: "gone", chatId: "first" };
  const remove = [
    key("routines.list", { botId: "gone" }),
    key("skills.list", { botId: "gone" }),
    key("threads.get", target),
    key("threads.get", target, ""),
    key("threads.replies", { chatBotId: "gone", chatId: "second" }),
  ];
  const keep = [
    key("threads.get", { chatBotId: "kept", chatId: "another" }),
    key("routines.list", { botId: "kept" }),
    key("bots.list", {}),
    key("threads.get", target, "other"),
    key("threads.get", target, "s", "another"),
  ];
  for (const query of [...remove, ...keep]) queryClient.setQueryData(query, []);
  const { thread, forget, roster } = visit(null);
  await forget();
  expect(roster()).toEqual([kept]);
  expect(
    queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.queryKey),
  ).toEqual(keep);
  expect(thread.commitSnapshot).not.toHaveBeenCalled();
});

it.each([{ groupId: "g" }, { spaceId: "other" }, { botId: "kept" }])(
  "keeps a different open thread (%j) when removing a bot",
  async (other) => {
    const snapshot = { botId: "gone", ...other } as ThreadSnapshot;
    const { thread, forget } = visit(snapshot);
    await forget();
    expect(thread.snapshotRef.current).toBe(snapshot);
    expect(thread.resetHistory).not.toHaveBeenCalled();
  },
);

it("prevents an old prefetch or a cold restart from restoring a deleted bot", async () => {
  // Run the actual disk cache over a store that survives the second client's cold start.
  const store = new Map<string, CachedRecord>();
  const backend: LocalCacheBackend = {
    getByScope: async (scope) => [...store.values()].filter((row) => row.scope === scope),
    getByUserScope: async (userScope) =>
      [...store.values()].filter((row) => row.userScope === userScope),
    put: async (row) => {
      store.set(row.key, row);
    },
    deleteKeys: async (keys) => {
      for (const id of keys) store.delete(id);
    },
    deleteUserScope: vi.fn(),
    clearAll: vi.fn(),
  };
  const disk = createLocalCache(backend);
  await disk.setUser("u");
  vi.spyOn(localCache, "forgetThreads").mockImplementation(disk.forgetThreads);
  vi.spyOn(localCache, "persistThread").mockImplementation(disk.persistThread);
  const snapshot = { botId: "gone", threadId: "extra", messages: [] } as unknown as ThreadSnapshot;
  const sidebar = {
    me: { userId: "u", spaceId: "s" },
    thread: snapshot,
  } as unknown as AppBootstrap;
  for (const space of ["s", null]) queryClient.setQueryData(spaceSeedKey("u", space), sidebar);
  await disk.persistBootstrap("u", "s", sidebar);
  const input = { botId: "gone" };
  // An older build could have written the extra snapshot under its bot's main disk key.
  await disk.persistThread("u", "s", input, snapshot);
  await disk.persistThread("u", "other", input, { ...snapshot, threadId: "other" });
  const queries = spaceQueries("u", "s");
  const mainKey = queries.threads.get.queryKey({ input });
  const late = deferred<ThreadSnapshot>();
  const rpc = { threads: { get: () => late.promise } } as unknown as RpcClient;
  const warming = prefetchThread(queries, rpc, input);
  const { forget, thread } = visit(snapshot);
  await forget();
  late.resolve({ ...snapshot, threadId: "main" });
  await warming;
  expect(thread.snapshotRef.current).toBeNull();
  expect(thread.resetHistory).toHaveBeenCalledOnce();
  expect(queryClient.getQueryData(mainKey)).toBeUndefined();
  for (const space of ["s", null]) {
    expect(queryClient.getQueryData(spaceSeedKey("u", space))?.thread).toBeNull();
  }
  queryClient.clear();
  const cold = createLocalCache(backend);
  await cold.setUser("u");
  await cold.hydrateSpace(queryClient, "u", "s");
  expect(queryClient.getQueryData(mainKey)).toBeUndefined();
  expect(queryClient.getQueryData(spaceSeedKey("u", "s"))?.thread).toBeNull();
  await cold.hydrateSpace(queryClient, "u", "other");
  const other = spaceQueries("u", "other").threads.get.queryKey({ input });
  expect(queryClient.getQueryData(other)?.threadId).toBe("other");
});

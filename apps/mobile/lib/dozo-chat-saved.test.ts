import { beforeEach, expect, it, vi } from "vitest";
import type { MobileSnapshot, MobileSpace } from "./api/mobile-types";
import {
  composerDraftScope,
  readComposerDraft,
  writeComposerDraft,
} from "./composer/composer-draft";
import type { SavedChatsScope } from "./inbox/saved-chats";
import { forgetUnlistedThreads, readSavedThread, writeSavedThread } from "./inbox/saved-chats";
import { mobileSearchDestination } from "./search/search-destination";
import { notifyConversationCleared } from "./thread/conversation-cleared";

const files = vi.hoisted(() => new Map<string, string>());
const io = vi.hoisted(() => ({
  mtime: 0,
  reads: 0,
  server: "https://api.example.test",
  rpc: vi.fn(),
}));
vi.mock("./api/api-server", () => ({}));
vi.mock("./auth/api-auth", () => ({}));
vi.mock("./api/api-live", () => ({}));
vi.mock("./api/api", () => ({
  currentApiBase: () => io.server,
  rpc: io.rpc,
  captureApiRequestContext: async (spaceId: string) => ({
    apiBase: io.server,
    sessionGeneration: 1,
    headers: { "x-rakazo-space-id": spaceId },
  }),
  selectedSpaceId: () => "space-a",
  currentSpaceSelectionGeneration: () => 1,
}));
vi.mock("./artifacts/artifact-cache-session", () => ({ artifactCacheSession: async () => "ns-1" }));
vi.mock("./integrations-cache", () => ({
  isIntegrationsScopeCurrent: () => true,
  integrationsCacheScope: async () => null,
}));
vi.mock("./api/session", () => ({
  currentSessionGeneration: () => 1,
  loadSessionToken: async () => "fake-token",
  loadVerifiedIntegrationsScope: async () => null,
  saveVerifiedIntegrationsScope: vi.fn(),
}));
vi.mock("expo-file-system", () => {
  class Directory {
    uri: string;
    constructor(...parts: Array<string | { uri: string }>) {
      this.uri = parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
    }
    get name() {
      return this.uri.split("/").pop()!;
    }
    get exists() {
      return [...files.keys()].some((path) => path.startsWith(`${this.uri}/`));
    }
    create() {}
    delete() {
      for (const path of [...files.keys()]) if (path.startsWith(`${this.uri}/`)) files.delete(path);
    }
    list() {
      const names = new Set(
        [...files.keys()]
          .filter((path) => path.startsWith(`${this.uri}/`))
          .map((path) => path.slice(this.uri.length + 1).split("/")[0]!),
      );
      return [...names].map((name) =>
        files.has(`${this.uri}/${name}`) ? new File(this, name) : new Directory(this, name),
      );
    }
    copySync() {}
  }
  class File extends Directory {
    override get exists() {
      return files.has(this.uri);
    }
    get size() {
      return (files.get(this.uri) ?? "").length;
    }
    get lastModified() {
      return io.mtime;
    }
    textSync() {
      io.reads += 1;
      return files.get(this.uri);
    }
    writeSync(value: string) {
      files.set(this.uri, value);
    }
    moveSync(destination: File) {
      files.set(destination.uri, files.get(this.uri)!);
      files.delete(this.uri);
    }
    override create() {
      files.set(this.uri, files.get(this.uri) ?? "");
    }
    override delete() {
      files.delete(this.uri);
    }
  }
  return { Directory, File, Paths: { cache: "cache", document: "document" } };
});

const scope: SavedChatsScope = {
  apiBase: "https://api.example.test",
  userId: "user-a",
  spaceId: "space-a",
  sessionGeneration: 1,
  selectionId: "space-a",
  namespace: "ns-1",
};
const snapshot = (threadId: string): MobileSnapshot =>
  ({
    botId: "bot-a",
    threadId,
    cursor: 3,
    olderCursor: null,
    run: null,
    messages: [{ id: `${threadId}-m`, role: "user", blocks: [{ kind: "text", text: "hi" }] }],
  }) as unknown as MobileSnapshot;

beforeEach(() => {
  files.clear();
  io.server = scope.apiBase;
  io.rpc.mockReset();
  io.mtime = 0;
  io.reads = 0;
});

// A bot's chats share the bot in their snapshots, so what tells them apart is the thread.
it("keeps an extra chat's saved copy apart from its bot's main chat's", () => {
  writeSavedThread(scope, "bot:bot-a", snapshot("thread-main"));
  writeSavedThread(scope, "chat:chat-1", snapshot("chat-1"));
  expect(readSavedThread(scope, "bot:bot-a")?.threadId).toBe("thread-main");
  expect(readSavedThread(scope, "chat:chat-1")?.threadId).toBe("chat-1");
  expect(readSavedThread(scope, "chat:chat-2")).toBeNull();
});

it("saves and reads only the thread a chat's file names", () => {
  // The main chat's snapshot never lands in an extra chat's file.
  writeSavedThread(scope, "chat:chat-1", snapshot("thread-main"));
  expect(readSavedThread(scope, "chat:chat-1")).toBeNull();
  expect(files.size).toBe(0);
});

it("checks the expected thread on cache hits and disk reads, including an extra chat", () => {
  io.mtime = 10;
  const target = "chat:chat-1";
  writeSavedThread(scope, target, snapshot("chat-1"));
  const cached = readSavedThread(scope, target, "chat-1");
  expect(cached?.threadId).toBe("chat-1");
  expect(readSavedThread(scope, target, "thread-main")).toBeNull();
  expect(readSavedThread(scope, target, "chat-1")).toBe(cached);
  expect(io.reads).toBe(0);
  io.mtime += 1;
  expect(readSavedThread(scope, target, "thread-main")).toBeNull();
  expect(io.reads).toBe(1);
  expect(readSavedThread(scope, target, "chat-1")?.threadId).toBe("chat-1");
  expect(io.reads).toBe(2);
  expect(readSavedThread(scope, target, "chat-2")).toBeNull();
  expect(io.reads).toBe(2);
});

it("keeps each chat's draft under its own key, the web's", () => {
  const main = composerDraftScope("user-a", "bot-1", undefined);
  const chat = composerDraftScope("user-a", "bot-1", undefined, undefined, "chat-1");
  const group = composerDraftScope("user-a", undefined, "group-1");
  expect(main?.threadKey).toBe("bot:bot-1");
  expect(chat?.threadKey).toBe("bot:bot-1:chat:chat-1");
  expect(group?.threadKey).toBe("group:group-1");
  writeComposerDraft(main!, "main text", []);
  writeComposerDraft(chat!, "chat text", []);
  expect(readComposerDraft(main).text).toBe("main text");
  expect(readComposerDraft(chat).text).toBe("chat text");
});

it("only migrates an older bot draft to its main chat, even when an extra chat opens first", () => {
  io.mtime = 1;
  const old = composerDraftScope("user-a", "bot-1", undefined);
  const main = composerDraftScope("user-a", "bot-1", undefined, "main");
  const extra = composerDraftScope("user-a", "bot-1", undefined, "chat-1", "chat-1");
  expect(writeComposerDraft(old!, "unsent main draft", [])).toBe(true);
  expect(readComposerDraft(extra).text).toBe("");
  expect(readComposerDraft(old).text).toBe("unsent main draft");
  expect(readComposerDraft(main).text).toBe("unsent main draft");
  expect(readComposerDraft(old).text).toBe("");
  expect(readComposerDraft(extra).text).toBe("");
});

it("opens a search hit in an extra chat there, not in the bot's main chat", () => {
  const hit = {
    kind: "message",
    botId: "bot-1",
    botName: "Ada",
    title: "Ada",
    messageId: "message-1",
  } as never;
  expect(mobileSearchDestination(hit)).toEqual({
    pathname: "/thread",
    params: { botId: "bot-1", name: "Ada", messageId: "message-1" },
  });
  expect(mobileSearchDestination({ ...(hit as object), chatId: "chat-1" } as never)).toEqual({
    pathname: "/thread",
    params: { botId: "bot-1", chatId: "chat-1", name: "Ada", messageId: "message-1" },
  });
});

it("checks extra-chat files against the authorized list and removes revoked copies without SQLite", async () => {
  const space = {
    id: "space-a",
    bots: [{ id: "bot-a", conversationMode: "shared" }],
    groups: [],
  } as unknown as MobileSpace;
  writeSavedThread(scope, "chat:kept", snapshot("kept"));
  writeSavedThread(scope, "chat:gone", snapshot("gone"));
  // Displace the extra chats from the warm memory cache before pruning.
  for (let i = 0; i < 25; i++) {
    const botId = `other-${i}`;
    writeSavedThread(scope, `bot:${botId}`, { ...snapshot(`main-${i}`), botId });
  }
  io.rpc.mockResolvedValueOnce({ chats: [{ id: "kept", botId: "bot-a" }] });
  await forgetUnlistedThreads(scope, [space]);
  expect(files.size).toBe(1);
  expect(readSavedThread(scope, "chat:kept")?.threadId).toBe("kept");
  expect(readSavedThread(scope, "chat:gone")).toBeNull();
  io.rpc.mockResolvedValueOnce({ chats: [] });
  await forgetUnlistedThreads(scope, [space]);
  expect(files.size).toBe(0);
  expect(readSavedThread(scope, "chat:kept")).toBeNull();
});

it("clears only the matching server's files without SQLite", () => {
  const remote = { ...scope, apiBase: "https://remote.example.test" };
  io.server = remote.apiBase;
  writeSavedThread(remote, "bot:bot-a", snapshot("remote"));
  io.server = scope.apiBase;
  writeSavedThread(scope, "bot:bot-a", snapshot("local"));
  writeSavedThread({ ...scope, namespace: "ns-2" }, "bot:bot-a", snapshot("also-local"));
  expect(files.size).toBe(3);
  notifyConversationCleared("bot-a");
  expect(files.size).toBe(1);
  expect(readSavedThread(scope, "bot:bot-a")).toBeNull();
  io.server = remote.apiBase;
  expect(readSavedThread(remote, "bot:bot-a")?.threadId).toBe("remote");
});

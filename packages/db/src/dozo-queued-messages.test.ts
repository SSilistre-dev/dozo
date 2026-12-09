import { DOZO_QUEUED_MESSAGES_MAX } from "@rakazo/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "./database/client.js";
import {
  editQueuedMessage,
  enqueueMessage,
  listQueuedMessages,
  removeQueuedMessage,
  reorderQueuedMessages,
  sendQueuedMessageNow,
  startQueuedMessage,
} from "./dozo-queued-messages.js";

const mocks = vi.hoisted(() => ({
  createMessage: vi.fn(),
  appendEvent: vi.fn(),
  loadAuthor: vi.fn(),
}));
vi.mock("./threads/messages.js", () => ({
  createThreadMessageInTransaction: mocks.createMessage,
  loadMessageAuthor: mocks.loadAuthor,
}));
vi.mock("./threads/events.js", () => ({ appendEventInTransaction: mocks.appendEvent }));

type QueuedRow = {
  id: string;
  spaceId: string;
  threadId: string;
  botId: string;
  userId: string;
  text: string;
  position: number;
};

const chat = { spaceId: "space-1", threadId: "thread-1", botId: "bot-1" };
const key = { id: "key-1", spaceId: "space-1", version: 1, key: new Uint8Array(32).fill(7) };

/** A database of queued rows that answers the module's SQL, with the chat's runs and members. */
function fakeDb(options: { encrypted?: boolean } = {}) {
  const rows: QueuedRow[] = [];
  const runs: Array<{ id: string; userId: string; trigger: string }> = [];
  const members = new Set(["me", "ben"]);
  const ordered = () => [...rows].sort((a, b) => a.position - b.position);
  const sql = (strings: TemplateStringsArray) => strings.join("?");
  const db = {
    rows,
    runs,
    members,
    ...(options.encrypted && {
      $contentEncryption: () => ({
        ring: {
          encryptWrites: true,
          preload: async () => {},
          current: async () => key,
          byId: async (id: string) => ({ ...key, id }),
        },
      }),
    }),
    $transaction: async (work: (tx: unknown) => unknown) => work(db),
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = sql(strings);
      if (text.includes("FOR UPDATE")) return [];
      if (text.includes("count(*)")) {
        const [userId] = values;
        return [
          {
            own: rows.filter((row) => row.userId === userId).length,
            next: Math.max(0, ...rows.map((row) => row.position)) + 1,
          },
        ];
      }
      if (text.includes("space_members")) return ordered().filter((row) => members.has(row.userId));
      if (text.includes('SELECT "threadId"')) {
        const [id, spaceId, userId] = values;
        return rows.filter((r) => r.id === id && r.spaceId === spaceId && r.userId === userId);
      }
      if (text.includes("SELECT id, position")) {
        const userId = values[2];
        // Copies, as a database answers: an update after the read does not change what was read.
        return ordered()
          .filter((row) => row.userId === userId)
          .map((row) => ({ ...row }));
      }
      if (text.includes("WHERE id =")) {
        const [id, userId] = values;
        return rows.filter((row) => row.id === id && row.userId === userId);
      }
      const userId = values[2];
      return ordered().filter((row) => row.userId === userId);
    },
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = sql(strings);
      if (text.includes("INSERT")) {
        const [id, spaceId, threadId, botId, userId, sealed, position] = values as [
          string,
          string,
          string,
          string,
          string,
          string,
          number,
        ];
        rows.push({ id, spaceId, threadId, botId, userId, text: sealed, position });
      } else if (text.includes("DELETE")) {
        rows.splice(
          rows.findIndex((row) => row.id === values[0]),
          1,
        );
      } else if (text.includes("SET text")) {
        rows.find((row) => row.id === values[1])!.text = values[0] as string;
      } else {
        rows.find((row) => row.id === values[1])!.position = values[0] as number;
      }
      return 1;
    },
    run: { findMany: vi.fn(async () => runs) },
    steeringMessage: { create: vi.fn() },
    message: { update: vi.fn() },
  };
  return db;
}

const asClient = (db: ReturnType<typeof fakeDb>) => db as unknown as PrismaClient;
const own = (id: string, userId = "me") => ({ id, spaceId: "space-1", userId });

describe("queued messages", () => {
  const createPendingRun = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    createPendingRun.mockResolvedValue(null);
    mocks.createMessage.mockResolvedValue({ id: "message-1" });
    mocks.appendEvent.mockResolvedValue({ seq: 5 });
    mocks.loadAuthor.mockResolvedValue({ id: "me", name: "Ada" });
  });

  const recordBackup = vi.fn(async () => {});
  const queue = (db: ReturnType<typeof fakeDb>, text: string, userId = "me") =>
    enqueueMessage(asClient(db), { ...chat, userId, text }, recordBackup);
  const start = (db: ReturnType<typeof fakeDb>) =>
    startQueuedMessage(asClient(db), chat, createPendingRun);
  const texts = (db: ReturnType<typeof fakeDb>, userId = "me") =>
    listQueuedMessages(asClient(db), { ...chat, userId }).then((r) => r.map((row) => row.text));

  it("seals the text with the Space's key and reads it back to its writer only", async () => {
    const db = fakeDb({ encrypted: true });
    await queue(db, "Secret plan");
    await queue(db, "Ben's", "ben");
    expect(db.rows[0]!.text).not.toContain("Secret");
    expect(await texts(db)).toEqual(["Secret plan"]);
    expect(await texts(db, "ben")).toEqual(["Ben's"]);
    expect(db.rows.map((row) => row.position)).toEqual([1, 2]);
  });

  it("refuses to open a sealed row without encryption or under another Space's key", async () => {
    const db = fakeDb({ encrypted: true });
    await queue(db, "x");
    const plain = { ...db, $contentEncryption: undefined };
    await expect(texts(plain)).rejects.toThrow("encryption is unavailable");
    const other = {
      ...db,
      $contentEncryption: () => ({
        ring: { byId: async () => ({ ...key, spaceId: "space-2" }) },
      }),
    };
    await expect(texts(other as unknown as typeof db)).rejects.toThrow("space mismatch");
  });

  it("records the chat's backup job with the message, and caps a writer's queue", async () => {
    const db = fakeDb();
    expect(await queue(db, "Go")).toEqual({ id: expect.any(String) });
    expect(recordBackup).toHaveBeenCalledWith(db);
    expect(createPendingRun).not.toHaveBeenCalled();
    for (let i = db.rows.length; i < DOZO_QUEUED_MESSAGES_MAX; i++) await queue(db, `m${i}`);
    await expect(queue(db, "one more")).rejects.toThrow(`Up to ${DOZO_QUEUED_MESSAGES_MAX}`);
  });

  it("edits, reorders within the writer's own places, and removes", async () => {
    const db = fakeDb({ encrypted: true });
    const a = await queue(db, "A");
    const theirs = await queue(db, "Theirs", "ben");
    const b = await queue(db, "B");
    await editQueuedMessage(asClient(db), own(a.id), "A2");
    await reorderQueuedMessages(asClient(db), { ...chat, userId: "me" }, [b.id, a.id]);
    expect(await texts(db)).toEqual(["B", "A2"]);
    expect(db.rows.find((row) => row.id === theirs.id)!.position).toBe(2);
    await expect(
      reorderQueuedMessages(asClient(db), { ...chat, userId: "me" }, [b.id, b.id]),
    ).rejects.toThrow("The queue changed");
    await expect(
      reorderQueuedMessages(asClient(db), { ...chat, userId: "me" }, [theirs.id]),
    ).rejects.toThrow("The queue changed");
    await expect(removeQueuedMessage(asClient(db), own(a.id, "ben"))).rejects.toThrow(
      "no longer queued",
    );
    await removeQueuedMessage(asClient(db), own(a.id));
    expect(await texts(db)).toEqual(["B"]);
  });

  it("reports a message gone between finding and locking it", async () => {
    const db = fakeDb();
    const a = await queue(db, "A");
    const query = db.$queryRaw;
    db.$queryRaw = async (strings, ...values) =>
      strings.join("?").includes('SELECT id, "spaceId"') ? [] : query(strings, ...values);
    await expect(editQueuedMessage(asClient(db), own(a.id), "x")).rejects.toThrow(
      "no longer queued",
    );
  });

  describe("once a turn has ended", () => {
    it("writes the first queued message of a member into the chat and starts its turn", async () => {
      const db = fakeDb();
      await queue(db, "From someone who left", "gone");
      await queue(db, "First");
      await queue(db, "Second");
      createPendingRun.mockResolvedValueOnce("run-2");
      expect(await start(db)).toEqual({ runId: "run-2", seq: 5, left: 1 });
      expect(mocks.createMessage).toHaveBeenCalledWith(db, {
        threadId: "thread-1",
        role: "user",
        blocks: [{ kind: "text", text: "First" }],
        authorUserId: "me",
      });
      expect(db.steeringMessage.create).toHaveBeenCalledWith({
        data: { messageId: "message-1", botId: "bot-1", userId: "me", runId: null },
      });
      expect(mocks.appendEvent).toHaveBeenCalledWith(
        db,
        expect.objectContaining({
          type: "thread.message.created",
          payload: expect.objectContaining({ author: { id: "me", name: "Ada" } }),
        }),
      );
      expect(db.rows.map((row) => row.text)).toEqual(["From someone who left", "Second"]);
    });

    it("waits while a turn holds the chat, paused for an answer too, and does nothing with no queue", async () => {
      const db = fakeDb();
      expect(await start(db)).toEqual({ runId: null, seq: null, left: 0 });
      await queue(db, "Later");
      db.runs.push({ id: "run-1", userId: "ben", trigger: "user" });
      expect(await start(db)).toEqual({ runId: null, seq: null, left: 1 });
      expect(db.rows).toHaveLength(1);
      expect(db.run.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: { in: expect.arrayContaining(["running", "waiting_input"]) },
          }),
        }),
      );
    });
  });

  describe("sending a queued message now", () => {
    it("steers the writer's own turn under way", async () => {
      const db = fakeDb();
      const a = await queue(db, "Now");
      db.runs.push({ id: "theirs", userId: "ben", trigger: "user" });
      db.runs.push({ id: "mine", userId: "me", trigger: "user" });
      const sent = await sendQueuedMessageNow(asClient(db), own(a.id), createPendingRun);
      expect(sent).toEqual({ chat: expect.objectContaining(chat), seq: 5, runId: null });
      expect(db.steeringMessage.create).toHaveBeenCalledWith({
        data: { messageId: "message-1", botId: "bot-1", userId: "me", runId: "mine" },
      });
      expect(db.message.update).toHaveBeenCalledWith({
        where: { id: "message-1" },
        data: { runId: "mine" },
      });
      expect(createPendingRun).not.toHaveBeenCalled();
      expect(db.rows).toHaveLength(0);
    });

    it("holds it for the next turn behind someone else's, which starts when the chat is free", async () => {
      const db = fakeDb();
      const a = await queue(db, "Now");
      db.runs.push({ id: "theirs", userId: "ben", trigger: "user" });
      createPendingRun.mockResolvedValueOnce(null);
      const sent = await sendQueuedMessageNow(asClient(db), own(a.id), createPendingRun);
      expect(sent.runId).toBeNull();
      expect(db.steeringMessage.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ runId: null }),
      });
      expect(db.message.update).not.toHaveBeenCalled();
      expect(createPendingRun).toHaveBeenCalled();
    });
  });
});

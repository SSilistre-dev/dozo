/**
 * Messages queued in a bot's chat while a turn ran (`dozo_queued_messages`). A queued message is
 * not in the chat: the turn under way never reads it. Once a turn ends and the chat is free, the
 * first one becomes a message there and its own turn (`startQueuedMessage`, after the turn's commit
 * and from the chat's keyed backup job). Only its writer reads, edits, reorders or sends it.
 */

import { randomUUID } from "node:crypto";
import type { MessageBlock } from "@rakazo/contracts";
import { DOZO_QUEUED_MESSAGES_MAX } from "@rakazo/contracts";
import {
  ACTIVE_RUN_STATUSES,
  CHAT_WAITING_RUN_TRIGGERS,
  ClientError,
  messageSteersRun,
  QUEUE_HOLDING_RUN_STATUSES,
} from "@rakazo/core";
import type { Prisma, PrismaClient } from "./database/client.js";
import { lockRows } from "./database/row-locks.js";
import { THREAD_LOCK_TRANSACTION_OPTIONS } from "./database/transaction-retry.js";
import { ciphertextKeyId, decryptText, encryptText } from "./encryption/content-crypto.js";
import { contentEncryptionOf, loadSpaceContentKeys } from "./encryption/content-encryption.js";
import { HOLDS_CHAT } from "./runs/chat-holding-runs.js";
import { appendEventInTransaction } from "./threads/events.js";
import { createThreadMessageInTransaction, loadMessageAuthor } from "./threads/messages.js";

const TABLE = "dozo_queued_messages";

type Db = Prisma.TransactionClient | PrismaClient;
type Chat = { spaceId: string; threadId: string; botId: string };
type Row = Chat & { id: string; userId: string; text: string };
type CreatePendingRun = (tx: Prisma.TransactionClient, chat: Chat) => Promise<string | null>;

const queuedMessageGone = () => new ClientError("NOT_FOUND", "That message is no longer queued");

const locationOf = (row: { id: string; userId: string }) => ({
  table: TABLE,
  column: "text",
  rowId: row.id,
  owner: row.userId,
});

/** Sealed with the Space's content key, as a message is; plain only where encryption is off. */
async function seal(db: Db, row: Omit<Row, "threadId" | "botId">): Promise<string> {
  const ring = contentEncryptionOf(db)?.ring;
  if (!ring?.encryptWrites) return row.text;
  return encryptText(await ring.current(row.spaceId), locationOf(row), row.text);
}

async function open(db: Db, row: Row): Promise<Row> {
  const keyId = ciphertextKeyId(row.text);
  if (!keyId) return row;
  const ring = contentEncryptionOf(db)?.ring;
  if (!ring) throw new Error("Queued message encryption is unavailable");
  const key = await ring.byId(keyId);
  if (key.spaceId !== row.spaceId) throw new Error("Queued message space mismatch");
  return { ...row, text: decryptText(key, locationOf(row), row.text) };
}

const lockThread = (tx: Prisma.TransactionClient, threadId: string) =>
  lockRows(tx, { threads: threadId });

/** The writer's own queued messages in the chat, in the order they are sent. */
export async function listQueuedMessages(
  db: Db,
  chat: { threadId: string; botId: string; userId: string },
): Promise<Array<{ id: string; text: string }>> {
  const rows = await db.$queryRaw<Row[]>`
    SELECT id, "spaceId", "threadId", "botId", "userId", text FROM "dozo_queued_messages"
    WHERE "threadId" = ${chat.threadId} AND "botId" = ${chat.botId} AND "userId" = ${chat.userId}
    ORDER BY position, "createdAt", id`;
  return Promise.all(rows.map(async (row) => ({ id: row.id, text: (await open(db, row)).text })));
}

/**
 * Queues the writer's message behind the chat's turns, and records the chat's backup job in the
 * same transaction (`recordBackup`). The caller starts it after commit (`startQueuedMessage`).
 */
export async function enqueueMessage(
  prisma: PrismaClient,
  input: Chat & { userId: string; text: string },
  recordBackup: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<{ id: string }> {
  const id = randomUUID();
  const text = await seal(prisma, { ...input, id });
  return prisma.$transaction(async (tx) => {
    await lockThread(tx, input.threadId);
    const [counts] = await tx.$queryRaw<Array<{ own: number; next: number }>>`
      SELECT count(*) FILTER (WHERE "userId" = ${input.userId})::int AS own,
        COALESCE(max(position), 0)::int + 1 AS next
      FROM "dozo_queued_messages" WHERE "threadId" = ${input.threadId} AND "botId" = ${input.botId}`;
    if (counts!.own >= DOZO_QUEUED_MESSAGES_MAX)
      throw new ClientError(
        "TOO_MANY_REQUESTS",
        `Up to ${DOZO_QUEUED_MESSAGES_MAX} messages can wait in a chat`,
      );
    await tx.$executeRaw`
      INSERT INTO "dozo_queued_messages" (id, "spaceId", "threadId", "botId", "userId", text, position)
      VALUES (${id}, ${input.spaceId}, ${input.threadId}, ${input.botId}, ${input.userId}, ${text},
        ${counts!.next})`;
    await recordBackup(tx);
    return { id };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/** The writer's queued message, under its chat's lock; not found once it was sent or removed. */
async function lockedOwn(
  tx: Prisma.TransactionClient,
  where: { id: string; spaceId: string; userId: string },
): Promise<Row> {
  const [chat] = await tx.$queryRaw<Array<{ threadId: string }>>`
    SELECT "threadId" FROM "dozo_queued_messages"
    WHERE id = ${where.id} AND "spaceId" = ${where.spaceId} AND "userId" = ${where.userId}`;
  if (!chat) throw queuedMessageGone();
  await lockThread(tx, chat.threadId);
  const [row] = await tx.$queryRaw<Row[]>`
    SELECT id, "spaceId", "threadId", "botId", "userId", text FROM "dozo_queued_messages"
    WHERE id = ${where.id} AND "userId" = ${where.userId}`;
  if (!row) throw queuedMessageGone();
  return row;
}

export async function editQueuedMessage(
  prisma: PrismaClient,
  where: { id: string; spaceId: string; userId: string },
  text: string,
): Promise<Chat> {
  const sealed = await seal(prisma, { ...where, text });
  return prisma.$transaction(async (tx) => {
    const row = await lockedOwn(tx, where);
    await tx.$executeRaw`UPDATE "dozo_queued_messages" SET text = ${sealed} WHERE id = ${row.id}`;
    return row;
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

export async function removeQueuedMessage(
  prisma: PrismaClient,
  where: { id: string; spaceId: string; userId: string },
): Promise<Chat> {
  return prisma.$transaction(async (tx) => {
    const row = await lockedOwn(tx, where);
    await tx.$executeRaw`DELETE FROM "dozo_queued_messages" WHERE id = ${row.id}`;
    return row;
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/**
 * Puts the named queued messages of the writer in the chat in the order of `ids`, in the places
 * they already hold, so the rest (theirs not named, anyone else's) keep theirs. A name that is not
 * one of them, or named twice, changes nothing.
 */
export async function reorderQueuedMessages(
  prisma: PrismaClient,
  chat: { threadId: string; botId: string; userId: string },
  ids: readonly string[],
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockThread(tx, chat.threadId);
    const rows = await tx.$queryRaw<Array<{ id: string; position: number }>>`
      SELECT id, position FROM "dozo_queued_messages"
      WHERE "threadId" = ${chat.threadId} AND "botId" = ${chat.botId} AND "userId" = ${chat.userId}
      ORDER BY position, "createdAt", id`;
    const named = rows.filter((row) => ids.includes(row.id));
    if (named.length !== ids.length || new Set(ids).size !== ids.length)
      throw new ClientError("CONFLICT", "The queue changed; try again");
    for (const [index, id] of ids.entries())
      await tx.$executeRaw`
        UPDATE "dozo_queued_messages" SET position = ${named[index]!.position} WHERE id = ${id}`;
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/**
 * Writes a queued message into the chat as its writer's message, as a send does, and hands it to
 * `runId` as steering, or, with none, holds it for the chat's next turn.
 */
async function postQueued(
  tx: Prisma.TransactionClient,
  row: Row,
  runId: string | null,
): Promise<number> {
  await tx.$executeRaw`DELETE FROM "dozo_queued_messages" WHERE id = ${row.id}`;
  const blocks: MessageBlock[] = [{ kind: "text", text: row.text }];
  const message = await createThreadMessageInTransaction(tx, {
    threadId: row.threadId,
    role: "user",
    blocks,
    authorUserId: row.userId,
  });
  await tx.steeringMessage.create({
    data: { messageId: message.id, botId: row.botId, userId: row.userId, runId },
  });
  if (runId) await tx.message.update({ where: { id: message.id }, data: { runId } });
  const event = await appendEventInTransaction(tx, {
    spaceId: row.spaceId,
    threadId: row.threadId,
    botId: row.botId,
    type: "thread.message.created",
    ...(runId ? { runId } : {}),
    payload: {
      messageId: message.id,
      role: "user",
      blocks,
      author: await loadMessageAuthor(tx, row.userId),
    },
  });
  return event.seq;
}

/**
 * The runs that keep the chat busy, as `createPendingSteeringRun` reads them (`statuses`): a
 * scheduled task or a bot's message that has not started goes after people's messages.
 */
const holdingRuns = (
  tx: Prisma.TransactionClient,
  chat: Chat,
  statuses: readonly string[] = QUEUE_HOLDING_RUN_STATUSES,
) =>
  tx.run.findMany({
    where: {
      threadId: chat.threadId,
      botId: chat.botId,
      status: { in: [...statuses] },
      ...HOLDS_CHAT,
      NOT: { status: "queued", startedAt: null, trigger: { in: [...CHAT_WAITING_RUN_TRIGGERS] } },
    },
    select: { id: true, userId: true, trigger: true },
  });

/** The queued messages of people still in the Space, first to be sent first. */
/** The chats of a thread with messages queued: those a Stop may have freed. */
export const queuedChats = (prisma: PrismaClient, threadId: string) =>
  prisma.$queryRaw<Chat[]>`
    SELECT DISTINCT "spaceId", "threadId", "botId" FROM "dozo_queued_messages"
    WHERE "threadId" = ${threadId}`;

const waitingRows = (tx: Db, chat: Chat) =>
  tx.$queryRaw<Row[]>`
    SELECT q.id, q."spaceId", q."threadId", q."botId", q."userId", q.text
    FROM "dozo_queued_messages" q
    JOIN "space_members" m ON m."spaceId" = q."spaceId" AND m."userId" = q."userId"
    WHERE q."threadId" = ${chat.threadId} AND q."botId" = ${chat.botId}
    ORDER BY q.position, q."createdAt", q.id`;

/**
 * With no turn of the chat under way or paused for an answer, the first queued message of someone
 * still in the Space becomes the chat's next message and `createPendingRun` starts its turn.
 * `left` counts the messages still waiting after it; `seq` is the message's event, when one was
 * sent. Never inside a turn's own transaction: a turn that pauses still holds the chat.
 */
export async function startQueuedMessage(
  prisma: PrismaClient,
  chat: Chat,
  createPendingRun: CreatePendingRun,
): Promise<{ runId: string | null; seq: number | null; left: number }> {
  // Most turns end with nothing queued: no thread lock for them.
  if (!(await waitingRows(prisma, chat)).length) return { runId: null, seq: null, left: 0 };
  await loadSpaceContentKeys(prisma, chat.spaceId);
  return prisma.$transaction(async (tx) => {
    await lockThread(tx, chat.threadId);
    const rows = await waitingRows(tx, chat);
    const [first] = rows;
    if (!first || (await holdingRuns(tx, chat, ACTIVE_RUN_STATUSES)).length > 0)
      return { runId: null, seq: null, left: rows.length };
    const seq = await postQueued(tx, await open(tx, first), null);
    return { runId: await createPendingRun(tx, chat), seq, left: rows.length - 1 };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/**
 * Sends the writer's queued message now: into the writer's own turn under way, as a send would
 * steer it, otherwise held for the next turn, which `createPendingRun` starts at once when the chat
 * is free. Returns the run to wake, if one was started.
 */
export async function sendQueuedMessageNow(
  prisma: PrismaClient,
  where: { id: string; spaceId: string; userId: string },
  createPendingRun: CreatePendingRun,
): Promise<{ chat: Chat; runId: string | null; seq: number }> {
  return prisma.$transaction(async (tx) => {
    const row = await open(tx, await lockedOwn(tx, where));
    const steered = (await holdingRuns(tx, row)).find(
      (run) => run.userId === row.userId && messageSteersRun("user", run.trigger),
    );
    const seq = await postQueued(tx, row, steered?.id ?? null);
    return { chat: row, seq, runId: steered ? null : await createPendingRun(tx, row) };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

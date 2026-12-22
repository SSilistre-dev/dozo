import type { Actor, DozoBotChat } from "@rakazo/contracts";
import {
  DOZO_BOT_CHATS_LIMIT_CODE,
  DOZO_BOT_CHATS_MAX,
  DOZO_BOT_CHATS_TOTAL_LIMIT_CODE,
  DOZO_BOT_CHATS_TOTAL_MAX,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  canEditBotRecord,
  clearDozoChatAllows,
  IsolationError,
  safeIsSpaceOwner,
  visibleBotSql,
} from "@rakazo/db";

// A bot's extra chats in the database: read, create, rename and archive one, within the limits.

type Db = Pick<PrismaClient, "$queryRaw">;
type Tx = Pick<Prisma.TransactionClient, "$queryRaw" | "$executeRaw" | "thread">;

type ChatRow = {
  threadId: string;
  botId: string;
  name: string;
  createdAt: Date;
  archivedAt: Date | null;
  unread: boolean | null;
  snoozedUntil: Date | null;
  mine: boolean | null;
};

/** A listed chat with what decides whether the caller may edit its bot. */
type ListedRow = ChatRow & {
  botUserId: string;
  conversationMode: string;
  access: string;
  spaceRole: string;
  memberRole: string | null;
};

/** The bot holds the most open extra chats, or the most it can ever hold, archived ones included. */
export class DozoBotChatsLimitError extends ClientError {
  constructor(total = false) {
    super(
      "CONFLICT",
      total
        ? `A bot holds at most ${DOZO_BOT_CHATS_TOTAL_MAX} chats, archived ones included.`
        : `A bot holds at most ${DOZO_BOT_CHATS_MAX} open chats. Archive one first.`,
      total ? DOZO_BOT_CHATS_TOTAL_LIMIT_CODE : DOZO_BOT_CHATS_LIMIT_CODE,
    );
  }
}

/** The caller made or changed the chat just now, unless `canChange` says otherwise. */
const toChat = (row: ChatRow, canChange = true): DozoBotChat => ({
  id: row.threadId,
  botId: row.botId,
  name: row.name,
  createdAt: row.createdAt.toISOString(),
  archivedAt: row.archivedAt?.toISOString() ?? null,
  unread: row.unread ?? false,
  snoozedUntil: row.snoozedUntil?.toISOString() ?? null,
  canChange,
});

/**
 * Extra chats in the caller's Space, oldest first, each with the caller's own read state: one
 * bot's, or without one every chat of the Space's bots that are not archived. A bot shared with
 * selected people lists its chats to them only. `canChange` answers as rename and archive do.
 */
export async function listChats(
  db: Db & Partial<Pick<PrismaClient, "spaceMember">>,
  actor: Actor,
  botId: string | undefined,
  includeArchived: boolean,
): Promise<DozoBotChat[]> {
  const spaceOwner = await safeIsSpaceOwner(db, actor);
  const visible = visibleBotSql(actor.userId, spaceOwner);
  const rows = await db.$queryRaw<ListedRow[]>`
    SELECT c."threadId", c."botId", c.name,
      c."createdAt" AT TIME ZONE 'UTC' AS "createdAt",
      c."archivedAt" AT TIME ZONE 'UTC' AS "archivedAt",
      r.unread, r."snoozedUntil", t."userId" = ${actor.userId} AS mine,
      b."userId" AS "botUserId", b."conversationMode", b.access, b."spaceRole",
      m.role AS "memberRole"
    FROM dozo_bot_chats c
    JOIN threads t ON t.id = c."threadId"
    JOIN bots b ON b.id = c."botId"
    LEFT JOIN bot_members m ON m."botId" = c."botId" AND m."userId" = ${actor.userId}
    LEFT JOIN thread_reads r ON r."threadId" = c."threadId" AND r."userId" = ${actor.userId}
    WHERE c."spaceId" = ${actor.spaceId}
      AND (${botId ?? null}::text IS NULL OR c."botId" = ${botId ?? null})
      AND (${botId ?? null}::text IS NOT NULL OR b."archivedAt" IS NULL)
      AND (${includeArchived}::boolean OR c."archivedAt" IS NULL)
      AND ${visible}
    ORDER BY c."createdAt", c."threadId"`;
  return rows.map((row) =>
    toChat(
      row,
      Boolean(row.mine) ||
        canEditBotRecord(
          { ...row, userId: row.botUserId },
          actor.userId,
          spaceOwner,
          row.memberRole,
        ),
    ),
  );
}

export async function chatRow(db: Db, actor: Actor, chatId: string): Promise<ChatRow> {
  const [row] = await db.$queryRaw<ChatRow[]>`
    SELECT c."threadId", c."botId", c.name,
      c."createdAt" AT TIME ZONE 'UTC' AS "createdAt",
      c."archivedAt" AT TIME ZONE 'UTC' AS "archivedAt",
      r.unread, r."snoozedUntil", t."userId" = ${actor.userId} AS mine
    FROM dozo_bot_chats c
    JOIN threads t ON t.id = c."threadId"
    LEFT JOIN thread_reads r ON r."threadId" = c."threadId" AND r."userId" = ${actor.userId}
    WHERE c."threadId" = ${chatId} AND c."spaceId" = ${actor.spaceId}`;
  if (!row) throw new IsolationError();
  return row;
}

/**
 * Under the bot's row lock, so two creates cannot both pass the count, and a bot archived or
 * deleted since the caller's check is refused. The lock does not hold up writes that only point
 * at the bot (its messages and runs).
 */
async function assertRoomForOneMore(tx: Tx, botId: string, creating: boolean) {
  const bot = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM bots WHERE id = ${botId} AND "archivedAt" IS NULL FOR NO KEY UPDATE`;
  if (bot.length === 0) throw new IsolationError();
  const [counts] = await tx.$queryRaw<{ open: number; total: number }[]>`
    SELECT count(*) FILTER (WHERE "archivedAt" IS NULL)::int AS open, count(*)::int AS total
    FROM dozo_bot_chats WHERE "botId" = ${botId}`;
  if (creating && (counts?.total ?? 0) >= DOZO_BOT_CHATS_TOTAL_MAX)
    throw new DozoBotChatsLimitError(true);
  if ((counts?.open ?? 0) >= DOZO_BOT_CHATS_MAX) throw new DozoBotChatsLimitError();
}

/**
 * A new extra chat: an ordinary thread of the bot's Space with no bot on it, so nothing that finds
 * a bot's chat by its bot (the main chat) ever finds this one, and its row here.
 */
export async function createChat(
  tx: Tx,
  actor: Actor,
  input: { botId: string; name: string },
): Promise<DozoBotChat> {
  await assertRoomForOneMore(tx, input.botId, true);
  const thread = await tx.thread.create({
    data: { spaceId: actor.spaceId, userId: actor.userId },
    select: { id: true },
  });
  await tx.$executeRaw`
    INSERT INTO dozo_bot_chats ("threadId", "botId", "spaceId", name)
    VALUES (${thread.id}, ${input.botId}, ${actor.spaceId}, ${input.name})`;
  return chatRow(tx, actor, thread.id).then((row) => toChat(row));
}

export async function renameChat(
  tx: Tx,
  actor: Actor,
  input: { chatId: string; name: string },
): Promise<DozoBotChat> {
  await tx.$executeRaw`
    UPDATE dozo_bot_chats SET name = ${input.name}
    WHERE "threadId" = ${input.chatId} AND "spaceId" = ${actor.spaceId}`;
  return chatRow(tx, actor, input.chatId).then((row) => toChat(row));
}

export async function archiveChat(
  tx: Tx,
  actor: Actor,
  input: { chatId: string; archived: boolean },
): Promise<DozoBotChat> {
  const row = await chatRow(tx, actor, input.chatId);
  if (input.archived === (row.archivedAt !== null)) return toChat(row);
  if (!input.archived) await assertRoomForOneMore(tx, row.botId, false);
  await tx.$executeRaw`
    UPDATE dozo_bot_chats
    SET "archivedAt" = CASE WHEN ${input.archived}::boolean THEN CURRENT_TIMESTAMP ELSE NULL END
    WHERE "threadId" = ${input.chatId} AND "spaceId" = ${actor.spaceId}`;
  // Allow in this chat ends with the chat: one taken out of the archive starts clean.
  if (input.archived) await clearDozoChatAllows(tx, input.chatId);
  return chatRow(tx, actor, input.chatId).then((row) => toChat(row));
}

import type { Actor, DozoBotChat } from "@rakazo/contracts";
import {
  DOZO_BOT_CHATS_LIMIT_CODE,
  DOZO_BOT_CHATS_MAX,
  DOZO_BOT_CHATS_TOTAL_LIMIT_CODE,
  DOZO_BOT_CHATS_TOTAL_MAX,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  canEditBotRecord,
  clearDozoChatAllows,
  IsolationError,
  isOwnerRole,
  lockRows,
  Prisma,
  safeIsSpaceOwner,
  visibleBotSql,
} from "@rakazo/db";

// A bot's extra chats in the database: read, create, rename and archive one, within the limits.

type Db = Pick<PrismaClient, "$queryRaw">;
type Tx = Pick<Prisma.TransactionClient, "$queryRaw" | "$executeRaw" | "thread">;

/**
 * The Dashboard has no thread.bot relation for an extra chat. Load the bots of open,
 * visible chats together, or only the one containing a card being dismissed.
 */
export async function dashboardChatBots(
  db: Db,
  actor: Actor,
  spaceOwner: boolean,
  messageId?: string,
) {
  const visible = visibleBotSql(actor.userId, spaceOwner);
  const rows = await db.$queryRaw<{ threadId: string; id: string; name: string; color: string }[]>`
    SELECT c."threadId", b.id, b.name, b.color
    FROM dozo_bot_chats c
    JOIN threads t ON t.id = c."threadId" AND t."spaceId" = c."spaceId"
    JOIN bots b ON b.id = c."botId" AND b."spaceId" = c."spaceId"
    WHERE c."spaceId" = ${actor.spaceId}
      AND t."botId" IS NULL AND t."groupId" IS NULL AND t."helperBotId" IS NULL
      AND t."memberBotId" IS NULL AND t."memberUserId" IS NULL
      AND t."externalConversationId" IS NULL AND t."sideChatOfMessageId" IS NULL
      AND c."archivedAt" IS NULL AND b."archivedAt" IS NULL
      AND b."conversationMode" = 'shared' AND ${visible}
      AND (${messageId ?? null}::text IS NULL OR c."threadId" = (
        SELECT "threadId" FROM messages WHERE id = ${messageId ?? null}
      ))`;
  return new Map(rows.map(({ threadId, ...bot }) => [threadId, bot]));
}

/** A card in an extra chat may omit its bot, but cannot name another chat's bot or run. */
export function dashboardCardForChat(
  botId: string,
  message: { threadId: string; botId: string | null; runId: string | null },
  run: { id: string; threadId: string; botId: string } | null,
): boolean {
  if (message.botId !== null && message.botId !== botId) return false;
  return (
    message.runId === null ||
    (run?.id === message.runId && run.botId === botId && run.threadId === message.threadId)
  );
}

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
  botArchived: boolean;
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
 * Shared extra chats in the caller's Space, oldest first, each with the caller's own read state: one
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
      b."userId" AS "botUserId", b."archivedAt" IS NOT NULL AS "botArchived",
      b."conversationMode", b.access, b."spaceRole",
      m.role AS "memberRole"
    FROM dozo_bot_chats c
    JOIN threads t ON t.id = c."threadId" AND t."spaceId" = c."spaceId"
    JOIN bots b ON b.id = c."botId" AND b."spaceId" = c."spaceId"
    LEFT JOIN bot_members m ON m."botId" = c."botId" AND m."spaceId" = c."spaceId" AND m."userId" = ${actor.userId}
    LEFT JOIN thread_reads r ON r."threadId" = c."threadId" AND r."userId" = ${actor.userId}
    WHERE c."spaceId" = ${actor.spaceId}
      AND b."conversationMode" = 'shared'
      AND (${botId ?? null}::text IS NULL OR c."botId" = ${botId ?? null})
      AND (${botId ?? null}::text IS NOT NULL OR b."archivedAt" IS NULL)
      AND (${includeArchived}::boolean OR c."archivedAt" IS NULL)
      AND ${visible}
    ORDER BY c."createdAt", c."threadId"`;
  return rows.map((row) =>
    toChat(
      row,
      !row.botArchived &&
        (Boolean(row.mine) ||
          canEditBotRecord(
            { ...row, userId: row.botUserId },
            actor.userId,
            spaceOwner,
            row.memberRole,
          )),
    ),
  );
}

async function lockChatBot(db: Db, spaceId: string, botId: string) {
  const locked = await lockRows(db, { bots: botId }, { mode: "noKeyUpdate", spaceId });
  if (locked[0] !== botId) throw new IsolationError();
}

/** A deletion locks the bot before cascading to its chats. Take the same order on changes. */
export async function chatRow(
  db: Db,
  actor: Pick<Actor, "spaceId" | "userId">,
  chatId: string,
  lockForBotId?: string,
): Promise<ChatRow> {
  if (lockForBotId !== undefined) await lockChatBot(db, actor.spaceId, lockForBotId);
  // dozo_bot_chats has no lockRows key. Only lock a row attached to the bot we locked above.
  const lock =
    lockForBotId === undefined
      ? Prisma.empty
      : Prisma.sql`AND c."botId" = ${lockForBotId} FOR NO KEY UPDATE OF c`;
  const [row] = await db.$queryRaw<(ChatRow & { visible: boolean; role: string })[]>`
    SELECT c."threadId", c."botId", c.name,
      c."createdAt" AT TIME ZONE 'UTC' AS "createdAt",
      c."archivedAt" AT TIME ZONE 'UTC' AS "archivedAt",
      r.unread, r."snoozedUntil", t."userId" = ${actor.userId} AS mine,
      ${visibleBotSql(actor.userId, false)} AS visible, sm.role
    FROM threads t
    JOIN dozo_bot_chats c ON c."threadId" = t.id AND c."spaceId" = t."spaceId"
    JOIN bots b ON b.id = c."botId" AND b."spaceId" = c."spaceId"
    JOIN space_members sm ON sm."spaceId" = c."spaceId" AND sm."userId" = ${actor.userId}
    LEFT JOIN thread_reads r ON r."threadId" = c."threadId" AND r."userId" = ${actor.userId}
    WHERE c."threadId" = ${chatId} AND c."spaceId" = ${actor.spaceId}
      AND b."conversationMode" = 'shared' AND b."archivedAt" IS NULL
    ${lock}`;
  if (!row || (!row.visible && !isOwnerRole(row.role))) throw new IsolationError();
  return row;
}

/**
 * Creation and import take the same bot lock that reopening already took with the chat.
 * Count in a fresh snapshot after the lock, including archived bots only on backup restore.
 */
export async function assertRoomForOneMore(
  tx: Db,
  spaceId: string,
  botId: string,
  action: "create" | "reopen" | "import" | "importArchived",
) {
  if (action !== "reopen") await lockChatBot(tx, spaceId, botId);
  const restoring = action === "import" || action === "importArchived";
  const [counts] = await tx.$queryRaw<{ open: number; total: number }[]>`
    SELECT count(c."threadId") FILTER (WHERE c."archivedAt" IS NULL)::int AS open,
      count(c."threadId")::int AS total
    FROM bots b LEFT JOIN dozo_bot_chats c ON c."botId" = b.id AND c."spaceId" = b."spaceId"
    WHERE b.id = ${botId} AND b."spaceId" = ${spaceId}
      AND b."conversationMode" = 'shared' AND (${restoring}::boolean OR b."archivedAt" IS NULL)
    GROUP BY b.id`;
  if (!counts) throw new IsolationError();
  if (action !== "reopen" && counts.total >= DOZO_BOT_CHATS_TOTAL_MAX)
    throw new DozoBotChatsLimitError(true);
  if (action !== "importArchived" && counts.open >= DOZO_BOT_CHATS_MAX)
    throw new DozoBotChatsLimitError();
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
  await assertRoomForOneMore(tx, actor.spaceId, input.botId, "create");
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
  input: { botId: string; chatId: string; name: string },
): Promise<DozoBotChat> {
  await chatRow(tx, actor, input.chatId, input.botId);
  await tx.$executeRaw`
    UPDATE dozo_bot_chats SET name = ${input.name}
    WHERE "threadId" = ${input.chatId} AND "spaceId" = ${actor.spaceId}`;
  return chatRow(tx, actor, input.chatId).then((row) => toChat(row));
}

export async function archiveChat(
  tx: Tx,
  actor: Actor,
  input: { botId: string; chatId: string; archived: boolean },
): Promise<DozoBotChat> {
  const row = await chatRow(tx, actor, input.chatId, input.botId);
  if (input.archived === (row.archivedAt !== null)) return toChat(row);
  if (!input.archived) await assertRoomForOneMore(tx, actor.spaceId, row.botId, "reopen");
  await tx.$executeRaw`
    UPDATE dozo_bot_chats
    SET "archivedAt" = CASE WHEN ${input.archived}::boolean THEN CURRENT_TIMESTAMP ELSE NULL END
    WHERE "threadId" = ${input.chatId} AND "spaceId" = ${actor.spaceId}`;
  // Allow in this chat ends with the chat: one taken out of the archive starts clean.
  if (input.archived) await clearDozoChatAllows(tx, input.chatId);
  return chatRow(tx, actor, input.chatId).then((row) => toChat(row));
}

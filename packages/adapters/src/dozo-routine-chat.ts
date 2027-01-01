import type { Prisma, PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  appendEventInTransaction,
  assertBotChatOpen,
  assertThreadVisible,
  ChatMovedError,
  createThreadMessageInTransaction,
  dozoBotChatOf,
  isHiddenExtraChat,
  isPrivateBot,
  isUniqueViolation,
  lockRows,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { routineHomeThreadId } from "./routines/routine-thread.js";

/**
 * Where a bot's routine posts: the chat it was made in or pointed at (`routines.threadId`), when
 * that is one of the shared bot's extra chats (`dozo_bot_chats`). Schedules, one-time waits, change
 * triggers, the daily digest, retries and Run now all go through here, so quiet hours, the 12-hour
 * catch-up, the daily send limit and the queue meet the same chat. Without a chat, or one that is
 * not the bot's, it is the bot's main chat, as before.
 *
 * An archived chat takes nothing new, so a routine pointed at one runs in the main chat instead
 * and says so there, once for that archiving: the work is not lost, and it never lands anywhere
 * unannounced. Bringing the chat back sends the routine there again.
 */

/** The archived chat a routine's runs stand in for in the main chat. */
export type DozoArchivedRoutineChat = { chatId: string; name: string; archivedAt: Date | null };

/** The thread a run of the routine posts in, with the archived chat it stands in for, if any. */
export type DozoRoutineThread = { id: string; dozoArchivedChat?: DozoArchivedRoutineChat };

export async function dozoRoutineThread(
  deps: { prisma: Pick<PrismaClient, "$queryRaw"> },
  routine: { threadId: string | null; spaceId: string },
  bot: { id: string; conversationMode: string; thread: { id: string } },
  /** The main, member or group chat accepted by routineHomeThreadId. */
  found: { id: string } | null,
): Promise<DozoRoutineThread> {
  // A private bot hides every shared chat, including its name and archive state.
  if (isPrivateBot(bot)) {
    if (!found) throw new ChatMovedError();
    return found;
  }
  // A routine pointed at one of the bot's extra chats runs there, whatever upstream resolved as
  // its home thread (for an extra chat it falls back to the main chat); a group or the main chat
  // already resolved correctly and needs no lookup.
  if (routine.threadId && routine.threadId !== found?.id) {
    const chat = await dozoBotChatOf(deps.prisma, {
      threadId: routine.threadId,
      botId: bot.id,
      spaceId: routine.spaceId,
    });
    if (chat && !chat.archived) return { id: routine.threadId };
    if (chat?.archived)
      return {
        id: found?.id ?? bot.thread.id,
        dozoArchivedChat: {
          chatId: routine.threadId,
          name: chat.name,
          archivedAt: chat.archivedAt,
        },
      };
  }
  return found ?? { id: bot.thread.id };
}

/** Resolve a notice in the same chat as a scheduled run without reviving a hidden member chat. */
export async function dozoRoutineNoticeThread(
  prisma: PrismaClient,
  routine: Parameters<typeof routineHomeThreadId>[1],
  botId: string,
): Promise<string | null> {
  const bot = await prisma.bot.findFirst({
    where: { id: botId, spaceId: routine.spaceId },
    select: { id: true, conversationMode: true, thread: { select: { id: true } } },
  });
  if (!bot?.thread) return null;
  const id = await routineHomeThreadId(prisma, routine, bot);
  if (!id) return null;
  const target = await dozoRoutineThread(
    { prisma },
    routine,
    { ...bot, thread: bot.thread },
    { id },
  );
  return target.id;
}

/** Hold off a mode switch until the run or message commits. A switch that won means retry. */
export async function lockDozoRoutineChat(
  tx: Prisma.TransactionClient,
  actor: { spaceId: string; userId: string },
  threadId: string,
): Promise<void> {
  const [locked] = await lockRows(
    tx,
    { threads: threadId },
    { mode: "keyShare", spaceId: actor.spaceId },
  );
  if (!locked) throw new ChatMovedError();
  await assertThreadVisible(tx, actor, threadId);
  await assertBotChatOpen(tx, threadId);
}

/** True when `threadId` is an open extra chat of the bot: a retry or test run may post there. */
export async function dozoOpenRoutineChat(
  db: Pick<PrismaClient, "$queryRaw">,
  input: { threadId: string | null; botId: string; spaceId: string },
): Promise<boolean> {
  if (!input.threadId) return false;
  const chat = await dozoBotChatOf(db, { ...input, threadId: input.threadId });
  if (!chat || chat.archived) return false;
  const [locked] = await lockRows(
    db,
    { threads: input.threadId },
    { mode: "keyShare", spaceId: input.spaceId },
  );
  return Boolean(locked) && !(await isHiddenExtraChat(db, input.threadId));
}

/** What the main chat shows, in the routine owner's language, for a routine of an archived chat. */
export function dozoRoutineChatNote(
  routineName: string,
  chatName: string,
  locale: string | null | undefined,
): string {
  return locale?.toLowerCase().startsWith("tr")
    ? `${routineName}, sohbeti ${chatName} arşivliyken buraya yazar.`
    : `${routineName} posts here while its chat ${chatName} is archived.`;
}

/**
 * Says in the main chat, once for each time its chat was archived, that the routine posts there
 * meanwhile. The key is the routine, the chat and when it was archived: a routine that wakes every
 * few minutes writes one line, and archiving the chat again after bringing it back writes a new one.
 */
export async function dozoNoteRoutineChat(
  deps: { prisma: PrismaClient; events: Pick<ThreadEvents, "notify"> },
  routine: { id: string; name: string; spaceId: string; userId: string },
  botId: string,
  thread: DozoRoutineThread,
): Promise<void> {
  const chat = thread.dozoArchivedChat;
  if (!chat) return;
  const clientNonce = `dozo-routine-chat:${routine.id}:${chat.chatId}:${chat.archivedAt?.getTime() ?? 0}`;
  const threadId = thread.id;
  try {
    const seq = await deps.prisma.$transaction(async (tx) => {
      const said = await tx.message.findUnique({
        where: { threadId_clientNonce: { threadId, clientNonce } },
        select: { id: true },
      });
      if (said) return undefined;
      const owner = await tx.user.findUnique({
        where: { id: routine.userId },
        select: { locale: true },
      });
      const text = dozoRoutineChatNote(routine.name, chat.name, owner?.locale);
      const blocks = [{ kind: "meta" as const, text }];
      const message = await createThreadMessageInTransaction(tx, {
        threadId,
        botId,
        role: "system",
        blocks,
        clientNonce,
      });
      // The message now holds a reference to the main chat. Discard the note if it was hidden.
      await assertBotChatOpen(tx, threadId);
      const event = await appendEventInTransaction(tx, {
        spaceId: routine.spaceId,
        threadId,
        botId,
        type: "thread.message.created",
        payload: { messageId: message.id, role: "system", blocks },
      });
      return event.seq;
    }, THREAD_LOCK_TRANSACTION_OPTIONS);
    if (seq !== undefined)
      await bestEffort("routine chat note signal", deps.events.notify(threadId, seq));
  } catch (cause) {
    // The routine runs either way; a wake racing this one already wrote the line.
    if (!isUniqueViolation(cause)) getLogger().error("dozo.routine_chat_note_failed", cause);
  }
}

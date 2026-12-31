import { stopThreadRuns } from "@rakazo/adapters";
import type {
  Actor,
  DozoBotChatArchiveInput,
  DozoBotChatCreateInput,
  DozoBotChatRenameInput,
  DozoBotChatsListInput,
  DozoRoutineChat,
  DozoRoutineChatSetInput,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  assertEditableBotInSpace,
  dozoBotChatOf,
  IsolationError,
  lockRows,
  routineActorVisibleWhere,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import {
  archiveChat,
  assertRoomForOneMore,
  chatRow,
  createChat,
  listChats,
  renameChat,
} from "./dozo-bot-chats-store.js";
import type { RouterDeps } from "./router.js";
import type { RouterContext } from "./routes/context.js";
import { resolveThreadTarget } from "./threads/thread-target.js";

export {
  archiveChat,
  createChat,
  DozoBotChatsLimitError,
  listChats,
  renameChat,
} from "./dozo-bot-chats-store.js";

/**
 * A shared bot's extra chats, for anyone in the Space who can chat with the bot, under the same check
 * that opens its main chat. Everyone sees one, so only who made it or may edit the bot renames or
 * archives it. Changing one leaves an archived bot's chats as they are, as its main
 * chat takes no new messages either. Inputs are the contract's, already checked. Reading and
 * writing an extra chat go through the chat routes, which take its id as `chatId`.
 */
export function dozoBotChats(deps: Pick<RouterDeps, "prisma" | "events" | "sandbox">) {
  const { prisma } = deps;
  const changed = (actor: Actor) =>
    bestEffort(
      "bot chats signal",
      deps.events?.publishRosterChange?.({ spaceIds: [actor.spaceId] }),
    );
  /** The chat, for someone who may change it. */
  const toChange = async (actor: Actor, chatId: string) => {
    const row = await chatRow(prisma, actor, chatId);
    await resolveThreadTarget(prisma, actor, { botId: row.botId });
    if (!row.mine) await assertEditableBotInSpace(prisma, actor, row.botId);
    return row;
  };
  /** As routines.update: a routine is changed by its owner, while they may edit its bot. */
  const assertOwnRoutine = async (actor: Actor, routine: { userId: string; botId: string }) => {
    if (routine.userId !== actor.userId)
      throw new ClientError("FORBIDDEN", "Only the routine's owner can change it.");
    await assertEditableBotInSpace(prisma, actor, routine.botId);
  };
  /**
   * A routine of a bot the caller may chat with, as routines.update finds one (an archived bot's
   * routines stay as they are), and where it posts now.
   */
  const routineOf = async (actor: Actor, routineId: string) => {
    const routine = await prisma.routine.findFirst({
      where: {
        id: routineId,
        spaceId: actor.spaceId,
        bot: { archivedAt: null },
        AND: [routineActorVisibleWhere(actor.userId)],
      },
      select: { id: true, userId: true, botId: true, threadId: true, memberUserId: true },
    });
    if (!routine) throw new IsolationError();
    const target = await resolveThreadTarget(prisma, actor, { botId: routine.botId });
    const state = async (): Promise<DozoRoutineChat> => {
      // A private routine stays with its member even when the bot is shared again.
      if (target.kind !== "bot" || target.bot.conversationMode !== "shared" || routine.memberUserId)
        return { chatId: null, editable: false };
      if (!routine.threadId || routine.threadId === target.threadId)
        return { chatId: null, editable: true };
      const chat = await dozoBotChatOf(prisma, {
        threadId: routine.threadId,
        botId: routine.botId,
        spaceId: actor.spaceId,
      });
      if (!chat) return { chatId: null, editable: false };
      return { chatId: chat.archived ? null : routine.threadId, editable: true };
    };
    return { routine, state: await state() };
  };
  return {
    async list(actor: Actor, input: DozoBotChatsListInput) {
      if (input.botId)
        await resolveThreadTarget(prisma, actor, { botId: input.botId }, { includeArchived: true });
      return { chats: await listChats(prisma, actor, input.botId, input.includeArchived ?? false) };
    },
    async create(actor: Actor, input: DozoBotChatCreateInput) {
      await resolveThreadTarget(prisma, actor, { botId: input.botId });
      const chat = await prisma.$transaction((tx) => createChat(tx, actor, input));
      await changed(actor);
      return { chat };
    },
    async rename(actor: Actor, input: DozoBotChatRenameInput) {
      const { botId } = await toChange(actor, input.chatId);
      const chat = await prisma.$transaction((tx) => renameChat(tx, actor, { ...input, botId }));
      await changed(actor);
      return { chat };
    },
    async routineChat(actor: Actor, input: { routineId: string }) {
      const { routine, state } = await routineOf(actor, input.routineId);
      if (!state.editable) return state;
      try {
        await assertOwnRoutine(actor, routine);
        return state;
      } catch (error) {
        if (error instanceof ClientError) return { ...state, editable: false };
        throw error;
      }
    },
    async setRoutineChat(actor: Actor, input: DozoRoutineChatSetInput) {
      const { routine, state } = await routineOf(actor, input.routineId);
      // A group's routine is not moved into a bot's chat, nor taken out of its group.
      if (!state.editable) throw new IsolationError();
      await assertOwnRoutine(actor, routine);
      await prisma.$transaction(async (tx) => {
        if (input.chatId) {
          // The routine's foreign key needs the thread before the bot, as a mode switch does.
          const locked = await lockRows(
            tx,
            { threads: input.chatId },
            { mode: "keyShare", spaceId: actor.spaceId },
          );
          if (!locked.length) throw new IsolationError();
          const chat = await chatRow(tx, actor, input.chatId, routine.botId);
          if (chat.botId !== routine.botId || chat.archivedAt) throw new IsolationError();
        }
        const changed = await tx.routine.updateMany({
          where: {
            id: routine.id,
            spaceId: actor.spaceId,
            userId: actor.userId,
            botId: routine.botId,
            memberUserId: null,
            threadId: routine.threadId,
            bot: { archivedAt: null, conversationMode: "shared" },
          },
          data: { threadId: input.chatId },
        });
        if (changed.count !== 1) throw new IsolationError();
      });
      await bestEffort(
        "routine chat signal",
        deps.events?.publishSpaceChange?.(actor.spaceId, "routines"),
      );
      return { chatId: input.chatId, editable: true };
    },
    async archive(actor: Actor, input: DozoBotChatArchiveInput) {
      const row = await toChange(actor, input.chatId);
      if (input.archived && !row.archivedAt) {
        // Nothing new is written to an archived chat, so a turn working in it stops first.
        const target = await resolveThreadTarget(prisma, actor, {
          chatBotId: row.botId,
          chatId: input.chatId,
        });
        await stopThreadRuns(deps, actor, target);
      }
      const chat = await prisma.$transaction((tx) =>
        archiveChat(tx, actor, { ...input, botId: row.botId }),
      );
      await changed(actor);
      return { chat };
    },
  };
}

/**
 * An extra chat from an account archive: its thread and its row in one transaction, as the
 * database wants a thread without an owner to be a bot chat when it commits.
 */
export async function dozoImportChat(
  prisma: Pick<PrismaClient, "$transaction">,
  input: {
    spaceId: string;
    userId: string;
    botId: string;
    chat: { name: string; archivedAt: string | null };
    thread: {
      historyCompactedUpToSeq: number | null;
      historyCompactionSummary: string | null;
      createdAt: string;
    };
  },
): Promise<string> {
  return prisma.$transaction(async (tx) => {
    // The limits hold for an archive too: a crafted one cannot give a bot more chats.
    await assertRoomForOneMore(
      tx,
      input.spaceId,
      input.botId,
      input.chat.archivedAt ? "importArchived" : "import",
    );
    const createdAt = new Date(input.thread.createdAt);
    const thread = await tx.thread.create({
      data: {
        spaceId: input.spaceId,
        userId: input.userId,
        historyCompactedUpToSeq: input.thread.historyCompactedUpToSeq,
        historyCompactionSummary: input.thread.historyCompactionSummary,
        createdAt,
      },
      select: { id: true },
    });
    const archivedAt = input.chat.archivedAt;
    await tx.$executeRaw`
      INSERT INTO dozo_bot_chats ("threadId", "botId", "spaceId", name, "createdAt", "archivedAt")
      VALUES (${thread.id}, ${input.botId}, ${input.spaceId}, ${input.chat.name},
        ${createdAt.toISOString()}::timestamptz,
        ${archivedAt ? new Date(archivedAt).toISOString() : null}::timestamptz)`;
    return thread.id;
  });
}

/** The app's routes for a bot's extra chats. */
export function dozoBotChatRoutes(ctx: RouterContext) {
  const chats = dozoBotChats(ctx.deps);
  const { authed } = ctx;
  return {
    dozoChats: {
      list: authed.dozoChats.list.handler(({ context, input }) => chats.list(context.actor, input)),
      create: authed.dozoChats.create.handler(({ context, input }) =>
        chats.create(context.actor, input),
      ),
      rename: authed.dozoChats.rename.handler(({ context, input }) =>
        chats.rename(context.actor, input),
      ),
      archive: authed.dozoChats.archive.handler(({ context, input }) =>
        chats.archive(context.actor, input),
      ),
      routineChat: authed.dozoChats.routineChat.handler(({ context, input }) =>
        chats.routineChat(context.actor, input),
      ),
      setRoutineChat: authed.dozoChats.setRoutineChat.handler(({ context, input }) =>
        chats.setRoutineChat(context.actor, input),
      ),
    },
  };
}

import type { Actor } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { dozoBotChatOf, IsolationError } from "@rakazo/db";
import { chatRow } from "./dozo-bot-chats-store.js";

/**
 * Which of a bot's chats a request names: its main chat (`botId`), or one of its extra chats
 * (`chatBotId` with `chatId`, `dozo_bot_chats`). An extra chat that is not this bot's in the
 * caller's Space or whose bot no longer shares its chats is not found. An archived extra chat is
 * found only where an archived bot's chat is (`includeArchived`, as the export and pins read):
 * nothing new is written to it, as nothing is to an archived bot's chat.
 */
export async function dozoChatThreadId(
  prisma: Pick<PrismaClient, "$queryRaw">,
  actor: Actor,
  botId: string,
  mainThreadId: string,
  input: { chatBotId?: string; chatId?: string },
  options: { includeArchived?: boolean } = {},
): Promise<string> {
  if (!input.chatBotId) {
    // A chat id travels only with chatBotId; one beside botId was not meant for this API.
    if (input.chatId) throw new IsolationError();
    return mainThreadId;
  }
  if (!input.chatId || input.chatBotId !== botId) throw new IsolationError();
  if (input.chatId === mainThreadId) return mainThreadId;
  const [row] = await prisma.$queryRaw<{ threadId: string }[]>`
    SELECT c."threadId" FROM dozo_bot_chats c
    JOIN bots b ON b.id = c."botId" AND b."spaceId" = c."spaceId"
    WHERE c."threadId" = ${input.chatId} AND c."botId" = ${botId} AND c."spaceId" = ${actor.spaceId}
      AND b."conversationMode" = 'shared'
      AND (${options.includeArchived ?? false}::boolean OR (c."archivedAt" IS NULL AND b."archivedAt" IS NULL))`;
  if (!row) throw new IsolationError();
  return row.threadId;
}

/**
 * A filter for the chats of a bot a side chat's message may be in: its main chat and its extra chats, open ones
 * unless archived ones are asked for. A side chat is named by its bot and its own id (never with
 * `chatId`), so the chat its message is in is looked up, not asked of the caller.
 */
export async function dozoSideChatParents(
  prisma: Pick<PrismaClient, "$queryRaw">,
  spaceId: string,
  botId: string,
  mainThreadId: string,
  options: { includeArchived?: boolean } = {},
): Promise<{ in: string[] }> {
  const rows = await prisma.$queryRaw<{ threadId: string }[]>`
    SELECT c."threadId" FROM dozo_bot_chats c
    JOIN bots b ON b.id = c."botId" AND b."spaceId" = c."spaceId"
    WHERE c."botId" = ${botId} AND c."spaceId" = ${spaceId}
      AND b."conversationMode" = 'shared'
      AND (${options.includeArchived ?? false}::boolean OR (c."archivedAt" IS NULL AND b."archivedAt" IS NULL))`;
  return { in: [mainThreadId, ...rows.map((row) => row.threadId)] };
}

/** A side upload needs the caller's own side chat of a message in an open, shared extra chat. */
export async function dozoOwnSideChat(
  db: Pick<PrismaClient, "$queryRaw">,
  actor: Pick<Actor, "spaceId" | "userId">,
  botId: string,
  threadId: string,
): Promise<boolean> {
  const [row] = await db.$queryRaw<{ threadId: string }[]>`
    SELECT dc."threadId"
    FROM threads t
    JOIN messages m ON m.id = t."sideChatOfMessageId"
    JOIN dozo_bot_chats dc ON dc."threadId" = m."threadId" AND dc."spaceId" = t."spaceId"
    WHERE t.id = ${threadId} AND t."spaceId" = ${actor.spaceId}
      AND t."memberUserId" = ${actor.userId}`;
  if (!row) return false;
  // False would let an old side upload fall through to the member's new private chat.
  // The upload repeats this check in its transaction, holding both rows until commit.
  const preflight = "$transaction" in db && typeof db.$transaction === "function";
  const parent = await chatRow(db, actor, row.threadId, preflight ? undefined : botId);
  if (parent.botId !== botId || parent.archivedAt) throw new IsolationError();
  return true;
}

/**
 * Where a recorded meeting goes. Its transcript names the bot and the chat it was recorded in as
 * the chat it expects (`expectedThreadId`), on every client; when that is one of this bot's open
 * extra chats in the caller's Space, it goes there. Anything else keeps the main chat's target,
 * whose check then refuses it as moved. `target` has already passed the bot's own access check. An
 * API from before this refuses such a send the same way, so it never lands in the main chat.
 */
export async function dozoMeetingTarget<
  Target extends
    | { kind: "bot"; botId: string; threadId: string; bot: { conversationMode: string } }
    | { kind: "group" },
>(
  prisma: Pick<PrismaClient, "$queryRaw">,
  actor: Actor,
  input: { meetingTranscript?: string; expectedThreadId?: string },
  target: Target,
): Promise<Target> {
  const threadId = input.expectedThreadId;
  if (!input.meetingTranscript || !threadId) return target;
  if (
    target.kind !== "bot" ||
    threadId === target.threadId ||
    target.bot.conversationMode !== "shared"
  )
    return target;
  const chat = await dozoBotChatOf(prisma, {
    threadId,
    botId: target.botId,
    spaceId: actor.spaceId,
  });
  return chat && !chat.archived ? { ...target, threadId } : target;
}

/** A group has one chat: naming an extra chat with it is not found. */
export function dozoRefuseChatOnGroup(input: { chatBotId?: string; chatId?: string }): void {
  if (input.chatId || input.chatBotId) throw new IsolationError();
}

/** True when a resolved bot target is one of the bot's extra chats. */
export function isDozoExtraChat(target: {
  kind: string;
  threadId: string;
  bot?: { thread?: { id: string } | null };
}): boolean {
  return target.kind === "bot" && target.threadId !== target.bot?.thread?.id;
}

/**
 * What extra chats do not do yet answers so, instead of acting on the bot's main chat.
 */
export class DozoExtraChatUnsupportedError extends ClientError {
  constructor(what: string) {
    super("BAD_REQUEST", `${what} works in a bot's main chat only.`, "dozo_extra_chat_unsupported");
  }
}

export function dozoMainChatOnly(
  target: Parameters<typeof isDozoExtraChat>[0],
  what: string,
): void {
  if (isDozoExtraChat(target)) throw new DozoExtraChatUnsupportedError(what);
}

/**
 * For a route that takes a chat target but reads its bot or group itself (an attachment, a
 * section): a bot's extra chat is not a target there. Without this, the bot and group would both
 * be unset and the route would act on the Space's first one. Answers `input`, so a route checks
 * and uses it in one expression.
 */
export function dozoBotOrGroupOnly<Input extends { chatBotId?: string; chatId?: string }>(
  input: Input,
): Input {
  if (input.chatBotId || input.chatId)
    throw new ClientError(
      "BAD_REQUEST",
      "Name the bot or the group here, not one of a bot's chats.",
      "dozo_extra_chat_not_a_target",
    );
  return input;
}

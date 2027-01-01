import type { Actor } from "@rakazo/contracts";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  advisoryLock,
  ChatMovedError,
  IsolationError,
  isOwnerRole,
  isPrivateBot,
  lockRows,
  SharedSpaceFullError,
  spaceContentLock,
  spaceMemberRole,
  visibleBotWhere,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { dozoSideChatParents } from "../dozo-chat-target.js";

type Owner = Pick<Actor, "spaceId" | "userId">;

// The quota check can still roll back a successful insert. A lost commit response cannot
// establish that, and an existing reference or a failed lookup must leave the bytes intact.
export async function dozoQuotaRollback(
  db: Pick<PrismaClient, "artifact">,
  spaceId: string,
  storageKey: string,
  error: unknown,
) {
  if (!(error instanceof SharedSpaceFullError)) return false;
  const existing = await bestEffort(
    "check for a saved upload after quota refusal",
    db.artifact.findFirst({ where: { spaceId, storageKey }, select: { id: true } }),
  );
  return existing === null;
}

async function ownSide(
  db: Pick<PrismaClient, "$queryRaw">,
  actor: Owner,
  botId: string,
  mainThreadId: string,
) {
  return {
    memberUserId: actor.userId,
    sideChatOfMessage: {
      threadId: await dozoSideChatParents(db, actor.spaceId, botId, mainThreadId),
    },
  };
}

/** The route has resolved the caller's current bot or group chat. Only a bot can have sides. */
export async function assertDozoUploadThread(
  db: Pick<PrismaClient, "thread" | "$queryRaw">,
  actor: Owner,
  target: { botId?: string; groupId?: string },
  mainThreadId?: string,
  expectedThreadId?: string,
) {
  if (!expectedThreadId || expectedThreadId === mainThreadId) return;
  if (!target.botId || target.groupId || !mainThreadId) throw new ChatMovedError();
  const side = await db.thread.findFirst({
    where: {
      id: expectedThreadId,
      spaceId: actor.spaceId,
      ...(await ownSide(db, actor, target.botId, mainThreadId)),
    },
    select: { id: true },
  });
  if (!side) throw new ChatMovedError();
}

/** Recheck the actual destination after streaming. An old side can survive a mode change. */
export async function dozoUploadTarget(
  tx: Prisma.TransactionClient,
  actor: Owner,
  input: { botId: string; groupId?: string },
  memberUserId: string | null,
  side: boolean,
): Promise<Prisma.ThreadWhereInput> {
  const { botId, groupId } = input;
  if (groupId) return { groupId };
  if (!side) return memberUserId ? { memberBotId: botId } : { botId };
  if (memberUserId !== actor.userId) throw new ChatMovedError();
  // Leaving a Space takes this lock exclusively before retiring private chats.
  await advisoryLock(tx, spaceContentLock(actor.spaceId), { mode: "shared" });
  await lockRows(tx, { bots: botId }, { spaceId: actor.spaceId, mode: "noKeyUpdate" });
  const role = await spaceMemberRole(tx, actor, { activeAccount: true, notPaused: true });
  if (!role) throw new IsolationError();
  const bot = await tx.bot.findFirst({
    where: {
      id: botId,
      spaceId: actor.spaceId,
      archivedAt: null,
      ...visibleBotWhere(actor.userId, isOwnerRole(role)),
    },
    select: {
      conversationMode: true,
      thread: { select: { id: true } },
      memberThreads: { where: { memberUserId: actor.userId }, select: { id: true } },
    },
  });
  if (!bot) throw new IsolationError();
  const main = isPrivateBot(bot) ? bot.memberThreads[0] : bot.thread;
  if (!main) throw new ChatMovedError();
  return ownSide(tx, actor, botId, main.id);
}

import type { Bot, PrismaClient, Thread } from "@rakazo/db";
import { isPrivateBot } from "@rakazo/db";

/** A personal check is for the owner's member chat, even if nobody else has joined yet. */
export function dozoPersonalCheckAllowed(
  bot: Pick<
    Bot,
    "id" | "userId" | "conversationMode" | "archivedAt" | "primaryForUserId" | "proactiveEnabled"
  >,
  thread: Pick<Thread, "memberBotId" | "memberUserId">,
  userId: string,
): boolean {
  return (
    isPrivateBot(bot) &&
    !bot.archivedAt &&
    bot.proactiveEnabled &&
    bot.primaryForUserId === userId &&
    bot.userId === userId &&
    thread.memberBotId === bot.id &&
    thread.memberUserId === userId
  );
}

/** Check-ins can outlive the owner's consent. Re-read it for each connector call. */
export async function dozoPersonalCheckCurrent(
  prisma: Pick<PrismaClient, "bot">,
  bot: Pick<Bot, "id" | "spaceId">,
  threadId: string,
  userId: string,
): Promise<boolean> {
  const current = await prisma.bot.findUnique({
    where: {
      id: bot.id,
      spaceId: bot.spaceId,
      userId,
      archivedAt: null,
      conversationMode: "private",
      primaryForUserId: userId,
      proactiveEnabled: true,
      memberThreads: { some: { id: threadId, memberUserId: userId } },
      space: {
        pausedAt: null,
        deletingAt: null,
        memberships: { some: { userId } },
      },
    },
    select: { id: true },
  });
  return Boolean(current);
}

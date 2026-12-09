import type { ThreadSnapshot } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { isSpaceOwner, OTHERS_CARD_ANSWERS } from "@rakazo/db";
import { threadSnapshot as upstreamThreadSnapshot } from "./thread-snapshot.js";
import type { ThreadTarget } from "./thread-target.js";

/**
 * A chat's snapshot, saying when the viewer owns its Space or its bot: the clients then offer them
 * the approval cards of other members' runs too, which the server lets that owner answer
 * (packages/db/src/dozo-space-owner-answers.ts), offering only the answers the server takes.
 * Reached through the routes' imports (brand.json).
 * A group chat says so only to the Space's owner: its runs are on several bots.
 */
export async function threadSnapshot(
  deps: { prisma: PrismaClient },
  target: ThreadTarget,
  viewerId?: string,
  read = upstreamThreadSnapshot,
): Promise<ThreadSnapshot> {
  const snapshot = await read(deps, target, viewerId);
  if (!viewerId) return snapshot;
  if (target.kind === "bot" && target.bot.userId === viewerId) return owned(snapshot);
  const thread = await deps.prisma.thread.findUnique({
    where: { id: target.threadId },
    select: { spaceId: true },
  });
  return thread && (await isSpaceOwner(deps.prisma, { spaceId: thread.spaceId, userId: viewerId }))
    ? owned(snapshot)
    : snapshot;
}

/** The owner's snapshot: they answer other members' approval cards, with only these answers. */
const owned = (snapshot: ThreadSnapshot): ThreadSnapshot => ({
  ...snapshot,
  viewerAnswersApprovals: true,
  othersCardAnswers: [...OTHERS_CARD_ANSWERS],
});

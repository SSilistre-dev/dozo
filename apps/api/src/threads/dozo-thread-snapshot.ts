import type { ThreadSnapshot } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { isSpaceOwner, OTHERS_CARD_ANSWERS } from "@rakazo/db";
import { threadSnapshot as upstreamThreadSnapshot } from "./thread-snapshot.js";
import type { ThreadTarget } from "./thread-target.js";

/**
 * A chat's snapshot, saying when the viewer owns its Space: the clients then offer them the
 * approval cards of other members' runs too, which the server lets the owner answer
 * (packages/db/src/dozo-space-owner-answers.ts), offering only the answers the server takes.
 * Reached through the routes' imports (brand.json).
 */
export async function threadSnapshot(
  deps: { prisma: PrismaClient },
  target: ThreadTarget,
  viewerId?: string,
  read = upstreamThreadSnapshot,
): Promise<ThreadSnapshot> {
  const snapshot = await read(deps, target, viewerId);
  if (!viewerId) return snapshot;
  const thread = await deps.prisma.thread.findUnique({
    where: { id: target.threadId },
    select: { spaceId: true },
  });
  return thread && (await isSpaceOwner(deps.prisma, { spaceId: thread.spaceId, userId: viewerId }))
    ? { ...snapshot, viewerOwnsSpace: true, othersCardAnswers: [...OTHERS_CARD_ANSWERS] }
    : snapshot;
}

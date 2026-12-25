import type { ThreadSnapshot } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { dozoMemberAllowsOnly, isSpaceOwner, OTHERS_CARD_ANSWERS } from "@rakazo/db";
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
  if (target.kind === "bot" && target.bot.userId === viewerId)
    return owned(deps.prisma, snapshot, viewerId);
  const thread = await deps.prisma.thread.findUnique({
    where: { id: target.threadId },
    select: { spaceId: true },
  });
  return thread && (await isSpaceOwner(deps.prisma, { spaceId: thread.spaceId, userId: viewerId }))
    ? owned(deps.prisma, snapshot, viewerId)
    : snapshot;
}

/**
 * The owner's snapshot: they answer other members' approval cards, with only these answers, and
 * only deny one that uses a saved card or pays (dozoMemberAllowsOnly, read from its effect). The
 * payments among those are named again, so the card says why the owner may only deny.
 */
async function owned(
  prisma: PrismaClient,
  snapshot: ThreadSnapshot,
  viewerId: string,
): Promise<ThreadSnapshot> {
  const runs = snapshot.activeRuns ?? (snapshot.run ? [snapshot.run] : []);
  const others = new Set(runs.filter((run) => run.userId !== viewerId).map((run) => run.id));
  const effectIds = snapshot.messages.flatMap((message) =>
    message.runId && others.has(message.runId)
      ? message.blocks.flatMap((block) =>
          block.kind === "ask" && block.status !== "answered" && block.approvalEffectId
            ? [block.approvalEffectId]
            : [],
        )
      : [],
  );
  const effects = effectIds.length
    ? await prisma.externalEffect.findMany({
        where: { id: { in: effectIds } },
        select: { id: true, kind: true, request: true },
      })
    : [];
  const denyOnly = effects.filter(dozoMemberAllowsOnly).map((effect) => effect.id);
  const payments = effects
    .filter((effect) => dozoMemberAllowsOnly(effect) === "payment")
    .map((effect) => effect.id);
  return {
    ...snapshot,
    viewerAnswersApprovals: true,
    othersCardAnswers: [...OTHERS_CARD_ANSWERS],
    ...(denyOnly.length ? { othersDenyOnly: denyOnly } : {}),
    ...(payments.length ? { othersPayments: payments } : {}),
  };
}

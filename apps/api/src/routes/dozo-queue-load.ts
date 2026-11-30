import type { Actor } from "@rakazo/contracts";
import { ACTIVE_RUN_STATUSES, QUEUE_HOLDING_RUN_STATUSES } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { readAccountWaits, storedMessageBlocks } from "@rakazo/db";
import type { QueueRun, QueueSnapshot } from "../dozo-queue-plan.js";
import { planQueue, queueLabel, waitsForChat } from "../dozo-queue-plan.js";

// What waits for a bot, read from the database and handed to the queue plan.

const RUN_FIELDS = {
  id: true,
  botId: true,
  userId: true,
  status: true,
  trigger: true,
  wakeAt: true,
  createdAt: true,
  threadId: true,
  sourceMessageId: true,
  startedAt: true,
  retryOfRunId: true,
  _count: { select: { attempts: true } },
  routine: { select: { name: true } },
} as const;

function queueRun({
  routine,
  startedAt,
  retryOfRunId,
  _count,
  ...run
}: {
  routine: { name: string } | null;
  startedAt: Date | null;
  retryOfRunId: string | null;
  _count: { attempts: number };
} & Omit<QueueRun, "routineName" | "waitsForChat">): QueueRun {
  return {
    ...run,
    routineName: routine?.name ?? null,
    waitsForChat: waitsForChat({ ...run, startedAt, retryOfRunId, attempts: _count.attempts }),
  };
}

/**
 * What waits for these bots, read in the caller's Space only. Names and words go only to the
 * person they belong to (`planQueue`); everything else here is ids, states and times.
 */
export async function loadDozoQueue(
  prisma: PrismaClient,
  actor: Pick<Actor, "spaceId" | "userId">,
  target: { threadId: string; botIds: string[] },
  now = new Date(),
) {
  const { spaceId } = actor;
  const botIds = { in: target.botIds };
  const [botRows, runRows, holdingRows, heldRows] = await Promise.all([
    prisma.bot.findMany({ where: { id: botIds, spaceId }, select: { id: true, computerId: true } }),
    prisma.run.findMany({
      where: { spaceId, botId: botIds, status: { in: ["queued", "leased", "running"] } },
      select: RUN_FIELDS,
    }),
    prisma.run.findMany({
      where: {
        spaceId,
        threadId: target.threadId,
        botId: botIds,
        status: { in: [...QUEUE_HOLDING_RUN_STATUSES] },
      },
      select: RUN_FIELDS,
    }),
    prisma.steeringMessage.findMany({
      where: {
        botId: botIds,
        runId: null,
        claimedAt: null,
        message: { threadId: target.threadId },
      },
      select: {
        botId: true,
        userId: true,
        message: { select: { id: true, seq: true, runId: true } },
      },
    }),
  ]);
  const bots = target.botIds.flatMap((id) => botRows.filter((bot) => bot.id === id));
  const computerIds = bots.flatMap((bot) => (bot.computerId ? [bot.computerId] : []));
  const leaseRows = computerIds.length
    ? await prisma.computerExecutionLease.findMany({
        where: { computerId: { in: computerIds }, expiresAt: { gt: now } },
        select: { computerId: true, botId: true, runId: true },
      })
    : [];
  const leaseRunRows = leaseRows.length
    ? await prisma.run.findMany({
        where: { spaceId, id: { in: leaseRows.map((lease) => lease.runId) } },
        select: RUN_FIELDS,
      })
    : [];
  // As the computer's own status reads a hold: an ended run's lease is a moment from release, a
  // run waiting for a takeover does not hold the computer, and a lease with no run is a boot.
  const leases = leaseRows.flatMap((lease): QueueSnapshot["leases"] => {
    const row = leaseRunRows.find((run) => run.id === lease.runId);
    if (!row) return [{ ...lease, run: null }];
    const active = (ACTIVE_RUN_STATUSES as readonly string[]).includes(row.status);
    return active && row.status !== "waiting_takeover" ? [{ ...lease, run: queueRun(row) }] : [];
  });

  const waits = await readAccountWaits(
    prisma,
    runRows.filter((run) => run.status === "queued").map((run) => run.id),
    now,
  );
  const runs = runRows.map((row) => ({ ...queueRun(row), accountOpensAt: waits.get(row.id) }));
  const held = heldRows.map((row) => ({
    messageId: row.message.id,
    botId: row.botId,
    userId: row.userId,
    seq: row.message.seq,
    runId: row.message.runId,
  }));
  // The caller's own words, from this conversation, for the caller's own work only.
  const ownMessageIds = [
    ...held.filter((message) => message.userId === actor.userId).map((m) => m.messageId),
    ...runs
      .filter((run) => run.userId === actor.userId && run.threadId === target.threadId)
      .flatMap((run) => (run.sourceMessageId ? [run.sourceMessageId] : [])),
  ];
  const messageRows = ownMessageIds.length
    ? await prisma.message.findMany({
        where: { id: { in: ownMessageIds }, threadId: target.threadId },
        select: { id: true, blocks: true },
      })
    : [];
  const previews = new Map<string, string>();
  for (const row of messageRows) {
    const text = storedMessageBlocks(row).find((block) => block.kind === "text")?.text;
    const label = text ? queueLabel(text) : null;
    if (label) previews.set(row.id, label);
  }

  return planQueue({
    actorUserId: actor.userId,
    threadId: target.threadId,
    now,
    bots,
    runs,
    holding: holdingRows.map(queueRun),
    leases,
    held,
    previews,
  });
}

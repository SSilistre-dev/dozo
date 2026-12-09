import type { Prisma, PrismaClient } from "./database/client.js";

/**
 * A group's leader (`dozo_group_leaders`): the member a message naming nobody reaches alone
 * (apps/api/src/dozo-group-leader.ts). The row outlives member edits, which recreate every member
 * row, so it counts only while its bot is still an active member.
 */

type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw"> | Prisma.TransactionClient;

/** The group's leader while it is an active member of the group, else null. */
export async function readDozoGroupLeader(db: Db, groupId: string): Promise<string | null> {
  const [row] = await db.$queryRaw<Array<{ botId: string }>>`
    SELECT l."botId" FROM dozo_group_leaders l
    JOIN chat_group_members m ON m."groupId" = l."groupId" AND m."botId" = l."botId"
    JOIN bots b ON b."id" = l."botId" AND b."archivedAt" IS NULL
    WHERE l."groupId" = ${groupId}`;
  return row?.botId ?? null;
}

/** Makes `botId` the group's leader, or leaves the group without one on null. */
export async function writeDozoGroupLeader(
  tx: Prisma.TransactionClient,
  leader: { groupId: string; spaceId: string; botId: string | null },
): Promise<void> {
  if (leader.botId === null) {
    await tx.$executeRaw`DELETE FROM dozo_group_leaders WHERE "groupId" = ${leader.groupId}`;
    return;
  }
  await tx.$executeRaw`
    INSERT INTO dozo_group_leaders ("groupId", "botId", "spaceId", "updatedAt")
    VALUES (${leader.groupId}, ${leader.botId}, ${leader.spaceId}, CURRENT_TIMESTAMP)
    ON CONFLICT ("groupId") DO UPDATE SET
      "botId" = EXCLUDED."botId",
      "updatedAt" = EXCLUDED."updatedAt"`;
}

import { ClientError } from "@rakazo/core";
import type { HeldLease, Prisma, PrismaClient } from "@rakazo/db";
import { assertLeaseHeld, runAsSystem } from "@rakazo/db";

type Chat = { botId: string; threadId: string; userId: string };
type Choice = { deviceId: string; allowed: boolean };

/** An unavailable device is still selected. Do not route its calls to a different browser. */
async function readChoice(db: Pick<Prisma.TransactionClient, "$queryRaw">, key: Chat) {
  const [row] = await db.$queryRaw<Choice[]>`
    SELECT COALESCE(c."deviceId", '') AS "deviceId",
      d.id IS NOT NULL AND d."revokedAt" IS NULL AND d."userId" = c."userId"
      AND d.kind = 'computer' AND b."userId" = c."userId" AND b."archivedAt" IS NULL
      AND NOT ('user_computer_shell' = ANY(b."disabledBuiltinTools"))
      AND NOT ('browser_sign_in' = ANY(b."disabledBuiltinTools"))
      AND (
        (b."conversationMode" = 'private' AND t."memberBotId" = b.id AND t."memberUserId" = c."userId")
        OR (b."conversationMode" = 'shared' AND t."botId" = b.id AND NOT EXISTS (
          SELECT 1 FROM space_members m WHERE m."spaceId" = c."spaceId" AND m."userId" <> c."userId"
        ))
      ) IS TRUE AS allowed
    FROM dozo_browser_choices c
    JOIN bots b ON b.id = c."botId" AND b."spaceId" = c."spaceId"
    JOIN threads t ON t.id = c."threadId" AND t."spaceId" = c."spaceId"
    LEFT JOIN user_devices d ON d.id = c."deviceId"
    WHERE c."threadId" = ${key.threadId} AND c."botId" = ${key.botId} AND c."userId" = ${key.userId}`;
  return row;
}

export async function browserChoice(prisma: PrismaClient, key: Chat): Promise<Choice | undefined> {
  return runAsSystem("read the owner's browser choice for this chat", () =>
    readChoice(prisma, key),
  );
}

export async function setBrowserChoice(
  prisma: PrismaClient,
  key: Chat & { spaceId: string },
  deviceId: string | null,
  lease: HeldLease,
) {
  await prisma.$transaction(async (tx) => {
    await assertLeaseHeld(tx, lease);
    lease.signal.throwIfAborted();
    if (deviceId === null) {
      await tx.$executeRaw`
        DELETE FROM dozo_browser_choices WHERE "threadId" = ${key.threadId}
        AND "spaceId" = ${key.spaceId} AND "botId" = ${key.botId} AND "userId" = ${key.userId}`;
      return;
    }
    await tx.$executeRaw`
      INSERT INTO dozo_browser_choices ("threadId", "botId", "spaceId", "userId", "deviceId")
      VALUES (${key.threadId}, ${key.botId}, ${key.spaceId}, ${key.userId}, ${deviceId})
      ON CONFLICT ("threadId") DO UPDATE SET "deviceId" = EXCLUDED."deviceId"
        WHERE dozo_browser_choices."botId" = EXCLUDED."botId"
        AND dozo_browser_choices."userId" = EXCLUDED."userId"
        AND dozo_browser_choices."spaceId" = EXCLUDED."spaceId"`;
    // Recheck after the human step. An ownership change, unpair or shared chat rolls back the write.
    if (!(await readChoice(tx, key))?.allowed)
      throw new ClientError("FORBIDDEN", "You can't use this computer.");
    lease.signal.throwIfAborted();
  });
}

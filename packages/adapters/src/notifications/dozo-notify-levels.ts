import type { NotificationMessage } from "@rakazo/adapter-kit";
import type { DozoNotifyLevel } from "@rakazo/contracts";
import { chatAlertNeedsAttention, dozoNotifyAllows } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { credentialDigest } from "../secrets/credential-digest.js";
import type { PushRecord } from "./push-token-store.js";

// How much a bot and each of an account's phones notify (dozo-notify-levels.ts in contracts).

type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;

/** Whether the bot announces only what needs its person. */
export async function readBotNeededOnly(prisma: Db, botId: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<unknown[]>`
    SELECT 1 FROM dozo_bot_notify_needed WHERE "botId" = ${botId}`;
  return rows.length > 0;
}

export async function writeBotNeededOnly(prisma: Db, botId: string, neededOnly: boolean) {
  if (neededOnly)
    await prisma.$executeRaw`
      INSERT INTO dozo_bot_notify_needed ("botId") VALUES (${botId}) ON CONFLICT DO NOTHING`;
  else await prisma.$executeRaw`DELETE FROM dozo_bot_notify_needed WHERE "botId" = ${botId}`;
}

/**
 * Whether a chat notice goes out at all: a reply in a bot's own chat is dropped when the bot
 * notifies only when needed. Group chats keep announcing, as they ignore the bot's switch. A
 * failed read lets the notice through.
 */
export async function dozoChatNoticeAllowed(
  prisma: Db,
  message: Pick<NotificationMessage, "kind" | "botId">,
  groupId: string | null,
): Promise<boolean> {
  if (groupId || chatAlertNeedsAttention(message.kind)) return true;
  return !(await bestEffort("read a bot's notify level", readBotNeededOnly(prisma, message.botId)));
}

export async function readDeviceLevel(
  prisma: Db,
  userId: string,
  token: string,
): Promise<DozoNotifyLevel> {
  const [row] = await prisma.$queryRaw<Array<{ level: DozoNotifyLevel }>>`
    SELECT level FROM dozo_push_device_levels
    WHERE "userId" = ${userId} AND "tokenDigest" = ${credentialDigest(token)}`;
  return row?.level ?? "all";
}

export async function writeDeviceLevel(
  prisma: Db,
  userId: string,
  token: string,
  level: DozoNotifyLevel,
) {
  const digest = credentialDigest(token);
  if (level === "all")
    await prisma.$executeRaw`
      DELETE FROM dozo_push_device_levels WHERE "userId" = ${userId} AND "tokenDigest" = ${digest}`;
  else
    await prisma.$executeRaw`
      INSERT INTO dozo_push_device_levels ("userId", "tokenDigest", level)
      VALUES (${userId}, ${digest}, ${level})
      ON CONFLICT ("userId", "tokenDigest")
      DO UPDATE SET level = EXCLUDED.level, "updatedAt" = CURRENT_TIMESTAMP`;
}

/** The phones this notice may reach. A failed read reaches them all. */
export async function dozoDevicesFor(
  prisma: Db,
  userId: string,
  kind: NotificationMessage["kind"],
  registrations: PushRecord[],
): Promise<PushRecord[]> {
  if (!registrations.length) return registrations;
  const rows = await bestEffort(
    "read device notify levels",
    prisma.$queryRaw<Array<{ tokenDigest: string; level: DozoNotifyLevel }>>`
      SELECT "tokenDigest", level FROM dozo_push_device_levels WHERE "userId" = ${userId}`,
  );
  const levels = new Map(rows?.map((row) => [row.tokenDigest, row.level]));
  return registrations.filter((registration) =>
    dozoNotifyAllows(levels.get(credentialDigest(registration.token)) ?? "all", kind),
  );
}

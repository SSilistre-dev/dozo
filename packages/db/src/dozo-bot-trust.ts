import type { DozoBotTrustLevel } from "@rakazo/contracts";
import { OrganizationApprovalError } from "./bots/approval-settings.js";
import type { Prisma, PrismaClient } from "./database/client.js";
import { organizationPolicyForSpace } from "./spaces/organization-policy.js";

/**
 * A bot's trust level (`dozo_bot_trust`, DOZO_BOT_TRUST_LEVELS in contracts). No row is `default`.
 * `trusted` counts only while the person who set it still owns the bot, and only for that person's
 * own runs: it never lifts another member's approvals over their connections.
 */

type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw"> | Prisma.TransactionClient;

/** The level that applies to one member's runs of the bot. */
export async function readDozoBotTrust(
  db: Pick<PrismaClient, "$queryRaw">,
  key: { botId: string; userId: string },
): Promise<DozoBotTrustLevel> {
  const [row] = await db.$queryRaw<
    Array<{ level: DozoBotTrustLevel; setBy: string; ownerId: string }>
  >`
    SELECT t.level, t."userId" AS "setBy", b."userId" AS "ownerId"
    FROM dozo_bot_trust t JOIN bots b ON b.id = t."botId"
    WHERE t."botId" = ${key.botId}`;
  if (!row) return "default";
  if (row.level === "always_ask") return "always_ask";
  return row.setBy === row.ownerId && row.ownerId === key.userId ? "trusted" : "default";
}

/**
 * Sets the level as the bot's owner; the caller checks ownership. Trust is refused while the
 * organization has Never ask off, as saveAutoReviewPreference refuses that mode: kept, it would come
 * back once the organization allows it again.
 */
export async function writeDozoBotTrust(
  db: Db & Pick<PrismaClient, "space">,
  key: { botId: string; spaceId: string; userId: string },
  level: DozoBotTrustLevel,
): Promise<void> {
  if (level === "default") {
    await db.$executeRaw`DELETE FROM dozo_bot_trust WHERE "botId" = ${key.botId}`;
    return;
  }
  if (level === "trusted" && !(await organizationPolicyForSpace(db, key.spaceId)).allowNeverAsk)
    throw new OrganizationApprovalError("Never ask");
  await db.$executeRaw`
    INSERT INTO dozo_bot_trust ("botId", "spaceId", "userId", level)
    VALUES (${key.botId}, ${key.spaceId}, ${key.userId}, ${level})
    ON CONFLICT ("botId")
    DO UPDATE SET "userId" = EXCLUDED."userId", level = EXCLUDED.level, "updatedAt" = CURRENT_TIMESTAMP`;
}

import type { PrismaClient } from "@rakazo/db";
import { readParkedRunIds } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";

/** The bot's runs that wait for an account and are not due; none when they cannot be read. */
export async function parkedRunIds(
  prisma: Pick<PrismaClient, "$queryRaw" | "$executeRaw">,
  botId: string,
  now: Date,
): Promise<string[]> {
  const ids = (await bestEffort("parked runs read", readParkedRunIds(prisma, botId, now))) ?? [];
  return ids.filter((id) => typeof id === "string");
}

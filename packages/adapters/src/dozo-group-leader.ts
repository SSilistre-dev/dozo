import type { PrismaClient } from "@rakazo/db";
import { readDozoGroupLeader } from "@rakazo/db";
import { loadGroupContext } from "./bots/group-handoff.js";
import { GROUP_LEADER_GUIDANCE } from "./dozo-group-leader.prompt.js";

/**
 * Upstream's group context, plus one line for the group's active leader so it knows messages that
 * name no one reach it alone (an anchored redirect in run-assembly-capabilities.ts).
 */
export async function dozoLoadGroupContext(
  prisma: PrismaClient,
  groupId: string,
  self: { id: string; name: string },
  sharedSpace = false,
): Promise<string | undefined> {
  const context = await loadGroupContext(prisma, groupId, self, sharedSpace);
  if (context === undefined) return context;
  const leader = await readDozoGroupLeader(prisma, groupId);
  return leader === self.id ? `${context}\n${GROUP_LEADER_GUIDANCE}` : context;
}

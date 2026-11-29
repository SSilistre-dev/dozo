import type { Prisma } from "@rakazo/db";

/**
 * Whether a run that already started still holds its chat for the scheduled tasks and other bots'
 * messages that wait for it (runs/lifecycle/chat-wait.ts): while it works, or while it waits a
 * short while between attempts. One queued to go on much later, as a run waiting for a model
 * account to open is (dozo-account-wait.ts), lets them go first instead of holding them for hours.
 */
export function startedRunHoldsChat(now: Date, waitMs: number): Prisma.RunWhereInput {
  return {
    OR: [
      { status: { not: "queued" } },
      { wakeAt: null },
      { wakeAt: { lte: new Date(now.getTime() + waitMs) } },
    ],
  };
}

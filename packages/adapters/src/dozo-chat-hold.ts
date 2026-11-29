import type { JobPublisher } from "@rakazo/adapter-kit";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { holdParkedRunForChat, readParkedRunIds } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { wakeRun } from "./runs/wakeups/wake-run.js";

/**
 * A run waiting for a model account (dozo-account-wait.ts) and its chat (runs/lifecycle/chat-wait.ts).
 * While it waits it holds no chat, so the chat's scheduled tasks and other bots' messages start in
 * the meantime. When it wakes while one of them still works in the chat, it waits for that one, so
 * the two never answer at once. Any other run waiting between attempts holds its chat as before.
 */

/** The bot's runs that wait for an account; none when they cannot be read. */
export async function parkedRunIds(
  prisma: Pick<PrismaClient, "$queryRaw" | "$executeRaw">,
  botId: string,
): Promise<string[]> {
  const ids = (await bestEffort("parked runs read", readParkedRunIds(prisma, botId))) ?? [];
  return ids.filter((id) => typeof id === "string");
}

/**
 * Whether the run, waking from a wait for an account, must wait a while longer for another run
 * working in its chat. When so, its wake moves `waitMs` on and its chat is told.
 */
export async function holdParkedRun(
  deps: {
    prisma: Pick<PrismaClient, "$queryRaw" | "$executeRaw">;
    jobs: Pick<JobPublisher, "enqueue">;
    events?: Pick<ThreadEvents, "publishSpaceChange">;
  },
  runId: string,
  now: Date,
  waitMs: number,
): Promise<boolean> {
  const until = new Date(now.getTime() + waitMs);
  const held = await bestEffort("parked run hold", holdParkedRunForChat(deps.prisma, runId, until));
  if (typeof held?.spaceId !== "string") return false;
  await wakeRun(deps.jobs, runId, { at: until });
  await bestEffort("parked run signal", deps.events?.publishSpaceChange?.(held.spaceId, "runs"));
  return true;
}

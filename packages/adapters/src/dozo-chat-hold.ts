import type { JobPublisher } from "@rakazo/adapter-kit";
import type { Prisma, PrismaClient, ThreadEvents } from "@rakazo/db";
import { holdParkedRunForChat, lockRunChat, readParkedRunIds } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { CHAT_WAIT_MS } from "./runs/lifecycle/chat-wait.js";
import { wakeRun } from "./runs/wakeups/wake-run.js";

/**
 * A run waiting for a model account (dozo-account-wait.ts) and its chat (runs/lifecycle/chat-wait.ts).
 * Until it is due it holds no chat, so the chat's scheduled tasks and other bots' messages start
 * meanwhile. Claiming it when due, under the chat's lock, waits for one of them still working
 * there, so the two never answer at once. Any other run waiting between attempts holds its chat as
 * before.
 */

/** Where a claim that held its run for the chat moved it to, for after the claim commits. */
export type ChatHold = { until?: Date; spaceId?: string };

/** The bot's runs that wait for an account and are not due; none when they cannot be read. */
export async function parkedRunIds(
  prisma: Pick<PrismaClient, "$queryRaw" | "$executeRaw">,
  botId: string,
  now: Date,
): Promise<string[]> {
  const ids = (await bestEffort("parked runs read", readParkedRunIds(prisma, botId, now))) ?? [];
  return ids.filter((id) => typeof id === "string");
}

/**
 * Inside a claim's transaction: whether the run, waking from a wait for an account, waits a while
 * longer for another run working in its chat (filling `hold`). A run that waits for its chat
 * (`chatWait` is its claim's condition) takes the chat's lock too, so the two claims take turns. A
 * fresh run asks nothing. A hold that cannot be read fails the claim.
 */
export async function holdForChat(
  tx: Prisma.TransactionClient,
  run: { id: string; status: string; startedAt: Date | null },
  now: Date,
  chatWait: object,
  hold: ChatHold,
): Promise<boolean> {
  const woken = run.status === "queued" && run.startedAt !== null;
  if (!woken && !Object.keys(chatWait).length) return false;
  await lockRunChat(tx, run.id);
  if (!woken) return false;
  const until = new Date(now.getTime() + CHAT_WAIT_MS);
  const moved = await holdParkedRunForChat(tx, run.id, now, until);
  if (!moved) return false;
  Object.assign(hold, { until, spaceId: moved.spaceId });
  return true;
}

/** After a claim that held its run: wakes it at its new time and tells its chat. */
export async function afterChatHold(
  deps: {
    jobs: Pick<JobPublisher, "enqueue">;
    events?: Pick<ThreadEvents, "publishSpaceChange">;
  },
  runId: string,
  hold: ChatHold,
): Promise<void> {
  if (!hold.until || !hold.spaceId) return;
  await wakeRun(deps.jobs, runId, { at: hold.until });
  await bestEffort("parked run signal", deps.events?.publishSpaceChange?.(hold.spaceId, "runs"));
}

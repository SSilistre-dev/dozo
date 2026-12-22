import type { BackgroundJob, JobPublisher } from "@rakazo/adapter-kit";
import { RetryJobLaterError } from "@rakazo/adapter-kit";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { createPendingSteeringRun, queuedChats, runAsSystem, startQueuedMessage } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { wakeRun } from "./runs/wakeups/wake-run.js";

/**
 * Starting a chat's queued messages (packages/db/src/dozo-queued-messages.ts). A message queued
 * records the chat's backup job in its own transaction; a turn that ends (completes, fails, is
 * stopped or expires) starts the next one at once after its commit. The job catches a turn end no
 * process acted on, such as a crash before that, and waits again while the chat is busy.
 */

type Chat = { spaceId: string; threadId: string; botId: string };
type StartMessage = typeof startQueuedMessage;
type Deps = {
  prisma: PrismaClient;
  /** Without `cancel`, a backup job left behind finds nothing and ends. */
  jobs: Pick<JobPublisher, "enqueue"> & Partial<Pick<JobPublisher, "cancel">>;
  events?: Pick<ThreadEvents, "notify" | "publishSpaceChange">;
};

/** How long the backup job waits, and waits again while a turn holds the chat. */
const QUEUE_START_BACKUP_MS = 2 * 60_000;

const queueStartJobKey = (chat: Chat) => `dozo.queue-start:${chat.threadId}:${chat.botId}`;

export function queueStartJob(chat: Chat, now = Date.now()): BackgroundJob {
  return {
    name: "dozo.queue-start",
    payload: { spaceId: chat.spaceId, threadId: chat.threadId, botId: chat.botId },
    replaceKey: queueStartJobKey(chat),
    availableAt: new Date(now + QUEUE_START_BACKUP_MS),
  };
}

/** Sends the chat's first queued message if the chat is free, and tells its readers. */
async function start(deps: Deps, chat: Chat, startMessage: StartMessage) {
  const started = await runAsSystem("start a chat's queued message", () =>
    startMessage(deps.prisma, chat, createPendingSteeringRun),
  );
  if (started.seq !== null) {
    await deps.events?.notify(chat.threadId, started.seq);
    await deps.events?.publishSpaceChange?.(chat.spaceId, "runs");
  }
  if (started.runId) await wakeRun(deps.jobs, started.runId);
  return started;
}

/**
 * After a message was queued or a turn ended, once committed: the next queued message starts if
 * the chat is free. With none left the backup job goes; behind a new turn it waits again. Never
 * fails its caller.
 */
export async function dozoStartQueued(
  deps: Deps,
  chat: Chat,
  startMessage: StartMessage = startQueuedMessage,
): Promise<void> {
  await bestEffort("start a queued message", startAndRearm(deps, chat, startMessage));
}

async function startAndRearm(deps: Deps, chat: Chat, startMessage: StartMessage) {
  const started = await start(deps, chat, startMessage);
  // Nothing started: no job to change. A backup left behind finds nothing to start and ends.
  if (started.seq === null) return;
  if (started.left === 0) await deps.jobs.cancel?.(queueStartJobKey(chat));
  else await deps.jobs.enqueue(queueStartJob(chat));
}

/** After a Stop's commit: each chat of the thread with messages queued starts its next one. */
export async function dozoStartQueuedInThread(
  deps: Deps,
  threadId: string,
  startMessage: StartMessage = startQueuedMessage,
): Promise<void> {
  await bestEffort(
    "start the queued messages of a stopped thread",
    (async () => {
      const chats = await runAsSystem("find a thread's queued chats", () =>
        queuedChats(deps.prisma, threadId),
      );
      for (const chat of chats) await startAndRearm(deps, chat, startMessage);
    })(),
  );
}

/** The chat's backup job: starts what a turn end left, and waits again while messages wait. */
export function dozoQueueStartJob(deps: Deps, startMessage: StartMessage = startQueuedMessage) {
  return async (chat: Chat) => {
    const started = await start(deps, chat, startMessage);
    if (started.left > 0) throw new RetryJobLaterError(QUEUE_START_BACKUP_MS, { held: true });
  };
}

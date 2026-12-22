import type { BackgroundJobHandlers, JobPublisher } from "@rakazo/adapter-kit";
import { historyCompactJobKey } from "@rakazo/adapter-kit";
import { compactionRequestJob, listPiCatalog } from "@rakazo/adapters";
import type { Actor, DozoChatContext } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { assertEditableBotInSpace } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { dozoMayEditBot } from "./dozo-may-edit-bot.js";
import type { RouterDeps } from "./router.js";
import type { RouterContext } from "./routes/context.js";
import { resolveThreadTarget } from "./threads/thread-target.js";

type CompactNow = BackgroundJobHandlers["history.compact"];

/** Spread into the router's dependencies: the summary job's own handler, to start a request at once. */
export function dozoChatContextWiring(handlers: Pick<BackgroundJobHandlers, "history.compact">): {
  dozoCompactNow: CompactNow;
} {
  return { dozoCompactNow: handlers["history.compact"] };
}

class NothingToCompactError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "Nothing to compact yet.", "dozo_nothing_to_compact");
  }
}

type Usage = {
  inputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
};

/**
 * What one model call sent, as a whole percent of the model's window: uncached input plus what was
 * read from and written to the prompt cache. Null without a measured input or a known window.
 */
export function contextPercent(usage: Usage | null, contextWindow: number | undefined) {
  if (!usage || usage.inputTokens === null || !contextWindow) return null;
  const sent = usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
  return Math.min(100, Math.round((sent * 100) / contextWindow));
}

type ThreadRow = {
  id: string;
  spaceId: string;
  botId: string | null;
  memberBotId: string | null;
  nextMessageSeq: number;
  historyCompactedUpToSeq: number | null;
  historyCompactionRetryAfterSeq: number | null;
};

/**
 * Whether upstream's summary would cover more of the chat now: it has a bot to summarize for,
 * messages after its summary, and no deferral after a summary that came out too long.
 */
export function compactable(thread: Omit<ThreadRow, "id" | "spaceId">): boolean {
  return (
    Boolean(thread.botId ?? thread.memberBotId) &&
    thread.nextMessageSeq - 1 > (thread.historyCompactedUpToSeq ?? -1) &&
    thread.nextMessageSeq >= (thread.historyCompactionRetryAfterSeq ?? 0)
  );
}

/** Runs that finished without calling a model (a message folded into a running turn) are skipped. */
const RECENT_RUNS = 5;

async function readContext(
  prisma: PrismaClient,
  thread: ThreadRow,
  mayCompact: boolean,
): Promise<DozoChatContext> {
  const runs = await prisma.run.findMany({
    where: { threadId: thread.id, status: "completed" },
    orderBy: { createdAt: "desc" },
    take: RECENT_RUNS,
    select: { id: true, userId: true, createdAt: true, sourceMessageId: true },
  });
  const oldest = runs.at(-1);
  // The newest answer call of those runs: the fullest request of the latest measured answer.
  const usage = oldest
    ? await prisma.usageRecord.findFirst({
        where: {
          spaceId: thread.spaceId,
          userId: { in: [...new Set(runs.map((run) => run.userId))] },
          createdAt: { gte: oldest.createdAt },
          runId: { in: runs.map((run) => run.id) },
          operationKind: "answer",
        },
        orderBy: { createdAt: "desc" },
        select: {
          runId: true,
          provider: true,
          model: true,
          inputTokens: true,
          cacheReadTokens: true,
          cacheWriteTokens: true,
        },
      })
    : null;
  const sourceId = runs.find((run) => run.id === usage?.runId)?.sourceMessageId;
  const cursor = thread.historyCompactedUpToSeq;
  // A summary that covers the message that run answered was written after it: its figure is old.
  const compactedSince =
    sourceId && cursor !== null
      ? ((await prisma.message.findUnique({ where: { id: sourceId }, select: { seq: true } }))
          ?.seq ?? Number.POSITIVE_INFINITY) <= cursor
      : false;
  const contextWindow = usage
    ? listPiCatalog().find((entry) => entry.provider === usage.provider && entry.id === usage.model)
        ?.contextWindow
    : undefined;
  return {
    percent: compactedSince ? null : contextPercent(usage, contextWindow),
    compactable: mayCompact && compactable(thread),
  };
}

/** Requests running in this process, by thread, with the furthest message asked for. */
const running = new Map<string, number>();

/**
 * Summarizes in this process at once; a request while one runs for the chat only moves how far it
 * goes. Done, the backup job goes; a failure moves it to now, for the queue's retry.
 */
async function startNow(
  compactNow: CompactNow,
  jobs: Pick<JobPublisher, "enqueue" | "cancel">,
  request: { threadId: string; userId: string; upToSeq: number },
) {
  const { threadId, userId } = request;
  const asked = running.get(threadId);
  running.set(threadId, Math.max(asked ?? -1, request.upToSeq));
  if (asked !== undefined) return;
  let upToSeq = -1;
  try {
    while (upToSeq < (running.get(threadId) ?? -1)) {
      upToSeq = running.get(threadId) ?? -1;
      await compactNow({ threadId, userId, upToSeq });
    }
    await jobs.cancel(historyCompactJobKey(threadId));
  } catch (error) {
    await jobs.enqueue({
      ...compactionRequestJob(threadId, userId, null, running.get(threadId) ?? upToSeq),
      availableAt: new Date(),
    });
    throw error;
  } finally {
    running.delete(threadId);
  }
}

export function dozoChatContextRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  const compactNow = (deps as RouterDeps & { dozoCompactNow?: CompactNow }).dozoCompactNow;

  /** The chat as anyone who may open it reaches it: the bot's main chat or one of its extra chats. */
  async function chatThread(actor: Actor, input: { botId: string; chatId?: string }) {
    const target = await resolveThreadTarget(
      deps.prisma,
      actor,
      input.chatId ? { chatBotId: input.botId, chatId: input.chatId } : { botId: input.botId },
    );
    return deps.prisma.thread.findUniqueOrThrow({
      where: { id: target.threadId },
      select: {
        id: true,
        spaceId: true,
        botId: true,
        memberBotId: true,
        nextMessageSeq: true,
        historyCompactedUpToSeq: true,
        historyCompactionRetryAfterSeq: true,
      },
    });
  }

  return {
    dozoChatContext: {
      get: authed.dozoChatContext.get.handler(async ({ context, input }) => {
        const thread = await chatThread(context.actor, input);
        const mayCompact =
          Boolean(thread.memberBotId) ||
          (await dozoMayEditBot(deps.prisma, context.actor, input.botId));
        return readContext(deps.prisma, thread, mayCompact);
      }),
      compact: authed.dozoChatContext.compact.handler(async ({ context, input }) => {
        const { userId } = context.actor;
        const thread = await chatThread(context.actor, input);
        // As threads.clear: a chat the bot's people share is changed by its editors, a member's
        // own private chat by that member.
        if (!thread.memberBotId)
          await assertEditableBotInSpace(deps.prisma, context.actor, input.botId);
        if (!compactable(thread)) throw new NothingToCompactError();
        const upToSeq = thread.nextMessageSeq - 1;
        await deps.jobs.enqueue(
          compactionRequestJob(thread.id, userId, thread.historyCompactedUpToSeq, upToSeq),
        );
        if (compactNow)
          void bestEffort(
            "chat compaction",
            startNow(compactNow, deps.jobs, { threadId: thread.id, userId, upToSeq }),
          );
        return { ok: true as const };
      }),
    },
  };
}

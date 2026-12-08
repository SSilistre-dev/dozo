import type { AgentRunRequest, BackgroundJob } from "@rakazo/adapter-kit";
import { HISTORY_COMPACT_MAX_ATTEMPTS, historyCompactJobKey } from "@rakazo/adapter-kit";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { appliedModelRole } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import {
  COMPACTION_BATCH_SIZE,
  SUMMARIZE_TIMEOUT_MAX_MS,
} from "./runtime/context/history-compaction.js";

type Scope = { userId: string; spaceId: string; botId?: string };
type Model = AgentRunRequest["model"];
type ResolveModel = (scope: Scope) => Promise<Model>;

export type CompactionModelSources = {
  /** What runs the thread: today's summarizer. Absent, compaction falls back on its own. */
  resolveModel?: ResolveModel;
  /** A model of the member's on the connection its role row names. */
  resolveConnectedModel: (
    scope: { userId: string; spaceId: string },
    provider: string,
    modelId: string,
    registerSecrets?: (values: string[]) => void,
    requireStoredSecret?: boolean,
    thinkingLevel?: string | null,
    credentialId?: string,
  ) => Promise<Model>;
};

type RoleClient = Parameters<typeof appliedModelRole>[0] &
  Pick<PrismaClient, "spaceSettingOverride">;

/** The first of the member's compaction role choices that resolves, in order; none, undefined. */
async function compactionRoleModel(
  prisma: RoleClient,
  sources: CompactionModelSources,
  { userId, spaceId }: Scope,
) {
  const { primary, backups } = await appliedModelRole(prisma, { userId, spaceId }, "compaction");
  for (const choice of primary ? [primary, ...backups] : []) {
    try {
      return await sources.resolveConnectedModel(
        { userId, spaceId },
        choice.provider,
        choice.modelId,
        undefined,
        false,
        choice.thinkingLevel ?? null,
        choice.credentialId,
      );
    } catch (error) {
      getLogger().warn("history.compact.model_unavailable", { error });
    }
  }
  return undefined;
}

/**
 * Runs one history compaction with the member's compaction role model, so summaries can run on
 * a cheaper model than the conversation. Without a choice, or when none resolves, the thread's
 * model writes it as before. When the role model fails the summary (the provider refuses it, or
 * the transcript does not fit its window), the same compaction runs once more on the thread's
 * model, so a bad choice never leaves the history unsummarized.
 */
export async function compactWithRoleModel(
  prisma: RoleClient,
  sources: CompactionModelSources,
  compact: (resolveModel?: ResolveModel) => Promise<void>,
) {
  const threadModel = sources.resolveModel;
  if (!threadModel) return compact();
  let roleModelUsed = false;
  try {
    await compact(async (scope) => {
      const model = await compactionRoleModel(prisma, sources, scope);
      roleModelUsed = Boolean(model);
      return model ?? threadModel(scope);
    });
  } catch (error) {
    if (!roleModelUsed) throw error;
    getLogger().warn("history.compact.role_model_failed", { error });
    await compact(threadModel);
  }
}

/**
 * A member's request to summarize a chat through `upToSeq` (dozo-chat-context): one compaction
 * batch after another until the summary covers that message, stopping early when a batch moves
 * nothing (refused, deferred or already done by another worker), then the roster signal tells the
 * clients to read the chat's context again. Without `upToSeq` it is upstream's single batch.
 */
export async function compactThrough(
  prisma: Pick<PrismaClient, "thread">,
  events: Pick<ThreadEvents, "publishRosterChange">,
  payload: { threadId: string; upToSeq?: number },
  compactOnce: () => Promise<void>,
) {
  const { upToSeq } = payload;
  if (upToSeq === undefined) return compactOnce();
  const read = () =>
    prisma.thread.findUnique({
      where: { id: payload.threadId },
      select: { spaceId: true, historyCompactedUpToSeq: true },
    });
  let thread = await read();
  let moved = false;
  while (thread && (thread.historyCompactedUpToSeq ?? -1) < upToSeq) {
    await compactOnce();
    const after = await read();
    if (after?.historyCompactedUpToSeq === thread.historyCompactedUpToSeq) break;
    moved = true;
    thread = after;
  }
  if (moved && thread)
    await bestEffort(
      "chat compaction signal",
      events.publishRosterChange?.({ spaceIds: [thread.spaceId] }),
    );
}

/**
 * The backup of a member's request to summarize a chat through `upToSeq`, started at once in the
 * process that took it: upstream's summary job under its own key, so a second request or an
 * automatic summary replaces it instead of adding one, due once every batch the request needs
 * has had its summarizer's longest time.
 */
export function compactionRequestJob(
  threadId: string,
  userId: string,
  compactedUpToSeq: number | null,
  upToSeq: number,
  now = Date.now(),
): BackgroundJob {
  const batches = Math.ceil((upToSeq - (compactedUpToSeq ?? -1)) / COMPACTION_BATCH_SIZE);
  return {
    name: "history.compact",
    payload: { threadId, userId, upToSeq },
    replaceKey: historyCompactJobKey(threadId),
    maxAttempts: HISTORY_COMPACT_MAX_ATTEMPTS,
    availableAt: new Date(now + batches * SUMMARIZE_TIMEOUT_MAX_MS + 60_000),
  };
}

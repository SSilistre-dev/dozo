import type { JobPublisher } from "@rakazo/adapter-kit";
import { RetryJobLaterError } from "@rakazo/adapter-kit";
import { LeaseHeldError, runAsSystem, runAsTenant } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { makeSpokenBriefing } from "./dozo-spoken-briefing-make.js";
import type { SpokenBriefingDeps, SpokenBriefingWork } from "./dozo-spoken-briefing-work.js";
import {
  BRIEFING_BACKUP_MS,
  HELD_RETRY_MS,
  spokenBriefingJob,
  spokenBriefingJobKey,
  takeSpokenBriefing,
} from "./dozo-spoken-briefing-work.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import { resolveRunModel } from "./runs/turn/run-model.js";

export { makeSpokenBriefing } from "./dozo-spoken-briefing-make.js";
export { parseBriefingScript } from "./dozo-spoken-briefing-script.js";
export { ownSpeechReady } from "./dozo-spoken-briefing-speech.js";
export type { SpokenBriefingDeps } from "./dozo-spoken-briefing-work.js";
export {
  BRIEFING_BACKUP_MS,
  BRIEFINGS_PER_DAY,
  spokenBriefingCoHost,
  spokenBriefingJobKey,
  takeSpokenBriefing,
} from "./dozo-spoken-briefing-work.js";

/**
 * A routine's spoken briefing: when a run of a routine with a co-host completes, its result is
 * written as a short script for the routine's bot and the co-host, each line spoken in its bot's
 * own voice on the owner's own voice connection, and the clips joined into one audio message
 * posted after the result. The text always stays; anything missing (a voice, a connection, a
 * script, a format that joins) leaves the result as the only message.
 */

/**
 * The briefing started at once: once it is posted or ended with the text only, its backup job
 * goes; a failure outside the model and speech calls moves the job to now, for the queue's retry.
 */
async function startNow(
  deps: SpokenBriefingDeps,
  jobs: Pick<JobPublisher, "enqueue" | "cancel">,
  work: SpokenBriefingWork,
) {
  try {
    await makeSpokenBriefing(deps, work);
  } catch (error) {
    if (error instanceof LeaseHeldError) return;
    await jobs.enqueue(spokenBriefingJob(work, new Date()));
    throw error;
  }
  await jobs.cancel(spokenBriefingJobKey(work.runId));
}

const begin = (work: () => Promise<unknown>) => {
  void bestEffort("spoken briefing", work());
};

/**
 * Called first thing after a run's completion commits, before the routine can be deleted (a
 * one-time routine is, with its briefing row). A routine run takes one of its routine's briefings
 * of the day and, in the same transaction, records the briefing's backup job with its co-host;
 * then the briefing starts in this process. Every other run costs nothing. Never fails the run.
 */
export async function dozoSpokenBriefingAfterRun(ctx: RunContext, start = begin): Promise<void> {
  const { deps, run } = ctx;
  const routineId = run.trigger === "routine" ? run.routineId : null;
  if (!routineId) return;
  await bestEffort(
    "spoken briefing",
    (async () => {
      const work = await deps.prisma.$transaction(async (tx) => {
        const coHostBotId = await takeSpokenBriefing(tx, routineId);
        if (!coHostBotId) return null;
        const taken = { runId: run.id, coHostBotId };
        await deps.jobs.enqueueIn(
          tx,
          spokenBriefingJob(taken, new Date(Date.now() + BRIEFING_BACKUP_MS)),
        );
        return taken;
      });
      if (!work) return;
      const briefingDeps: SpokenBriefingDeps = {
        prisma: deps.prisma,
        runtime: deps.runtime,
        secretStore: deps.secretStore,
        artifacts: deps.artifacts,
        events: deps.events,
        resolveModel: (scope) => resolveRunModel(deps, scope),
        maxUploadSizeBytes: deps.maxUploadSizeBytes,
        allowPrivateEndpoint: deps.mcpAllowPrivateEndpoint,
      };
      start(() => startNow(briefingDeps, deps.jobs, work));
    })(),
  );
}

/** The briefing's job: the backup of one started at once, or the retry of one that failed. */
export function dozoSpokenBriefingJob(
  deps: Omit<SpokenBriefingDeps, "resolveModel" | "allowPrivateEndpoint"> & {
    executor: { resolveModel: SpokenBriefingDeps["resolveModel"] };
  },
) {
  return async (work: SpokenBriefingWork) => {
    const owner = await runAsSystem("find the run a spoken briefing is for", () =>
      deps.prisma.run.findUnique({
        where: { id: work.runId },
        select: { spaceId: true, userId: true },
      }),
    );
    if (!owner) return;
    try {
      await runAsTenant(owner, () =>
        makeSpokenBriefing({ ...deps, resolveModel: deps.executor.resolveModel }, work),
      );
    } catch (error) {
      if (error instanceof LeaseHeldError) throw new RetryJobLaterError(HELD_RETRY_MS);
      throw error;
    }
  };
}

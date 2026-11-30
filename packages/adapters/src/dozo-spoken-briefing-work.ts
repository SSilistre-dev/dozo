import type {
  AgentRunRequest,
  AgentRuntime,
  ArtifactStore,
  BackgroundJob,
  SecretStore,
} from "@rakazo/adapter-kit";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { BRIEFING_MAX_LINES } from "./dozo-spoken-briefing.prompt.js";

// What a briefing is: its limits, its one job per run, what it needs and the rows that say which
// routine has a co-host and how many it spoke today (dozo-spoken-briefing.ts).

/** The script's model call. */
export const SCRIPT_TIMEOUT_MS = 60_000;
/** One line's speech call. */
export const LINE_TIMEOUT_MS = 30_000;
/**
 * A whole briefing, waits between tries included: the script, then every line spoken in turn,
 * then the upload. Past it the attempt ends and the result stays as text.
 */
export const BRIEFING_TIMEOUT_MS = 2 * SCRIPT_TIMEOUT_MS + BRIEFING_MAX_LINES * LINE_TIMEOUT_MS;
/** The backup job of a briefing started at once fires only once that attempt is surely over. */
export const BRIEFING_BACKUP_MS = BRIEFING_TIMEOUT_MS + 60_000;
/**
 * The most briefings one routine speaks in a day (UTC); past it the routine delivers text only, so
 * a routine that runs every few minutes cannot keep spending on speech.
 */
export const BRIEFINGS_PER_DAY = 3;
/**
 * Tries of one model or speech call within an attempt. A transient failure is tried again there,
 * so the script and the clips already spoken are kept; once the tries are used up, or for any
 * other failure, the attempt ends with the text only.
 */
export const CALL_ATTEMPTS = 3;
export const RETRY_DELAY_MS = 2_000;
/**
 * Runs of the job: the backup after a process stopped mid-briefing, and one more after a failure
 * outside the model and speech calls (the database, the file store).
 */
const BRIEFING_JOB_ATTEMPTS = 2;
/** A job that finds another process making the briefing looks again this much later. */
export const HELD_RETRY_MS = 60_000;
export const LEASE_TTL_MS = 60_000;

export const spokenBriefingJobKey = (runId: string) => `routine.spoken-briefing:${runId}`;

/** What a briefing needs, carried with its job: the routine and its row may be gone by then. */
export type SpokenBriefingWork = { runId: string; coHostBotId: string };

/** The briefing's one job per run: the backup of an attempt under way, or the retry of one that failed. */
export function spokenBriefingJob(work: SpokenBriefingWork, availableAt: Date): BackgroundJob {
  return {
    name: "routine.spoken-briefing",
    payload: work,
    availableAt,
    replaceKey: spokenBriefingJobKey(work.runId),
    maxAttempts: BRIEFING_JOB_ATTEMPTS,
  };
}

/** The briefing message's key in its chat: a second attempt for the same run writes nothing. */
export const briefingNonce = (runId: string) => `dozo-briefing:${runId}`;

type Model = AgentRunRequest["model"];
type Db = Pick<PrismaClient, "$queryRaw">;

export interface SpokenBriefingDeps {
  prisma: PrismaClient;
  runtime: AgentRuntime;
  secretStore: SecretStore;
  artifacts?: ArtifactStore;
  events: Pick<ThreadEvents, "notify" | "publishSpaceChange">;
  /** The routine's bot's own model, which writes the script. */
  resolveModel: (scope: { userId: string; spaceId: string; botId?: string }) => Promise<Model>;
  maxUploadSizeBytes?: number;
  /** The operator's choice that a self-hosted speech server may sit on a private address. */
  allowPrivateEndpoint?: boolean;
  /** The wait between tries of a call; tests pass 0. */
  retryDelayMs?: number;
}

/** The co-host a routine's briefing is spoken with; null when the routine has none. */
export async function spokenBriefingCoHost(db: Db, routineId: string): Promise<string | null> {
  const [row] = await db.$queryRaw<Array<{ coHostBotId: string }>>`
    SELECT "coHostBotId" FROM dozo_spoken_briefings WHERE "routineId" = ${routineId}`;
  return row?.coHostBotId ?? null;
}

/**
 * Takes one of the routine's briefings of the day (UTC) in one statement, and returns its co-host;
 * null when the routine has none or its briefings of the day are used up.
 */
export async function takeSpokenBriefing(db: Db, routineId: string): Promise<string | null> {
  const [row] = await db.$queryRaw<Array<{ coHostBotId: string }>>`
    UPDATE dozo_spoken_briefings SET
      "day" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date,
      "spoken" = CASE WHEN "day" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
        THEN "spoken" + 1 ELSE 1 END
    WHERE "routineId" = ${routineId}
      AND ("day" IS DISTINCT FROM (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
        OR "spoken" < ${BRIEFINGS_PER_DAY})
    RETURNING "coHostBotId"`;
  return row?.coHostBotId ?? null;
}

export type Run = { id: string; spaceId: string; userId: string; botId: string };

/** Why a briefing ended with the text only, for the log; never shown. */
export const textOnly = (runId: string, reason: string, error?: unknown) => {
  getLogger().warn("spoken briefing left as text", {
    "run.id": runId,
    reason,
    ...(error instanceof Error ? { error: error.name } : {}),
  });
};

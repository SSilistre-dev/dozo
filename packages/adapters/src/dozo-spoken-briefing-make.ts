import type { AdapterContext } from "@rakazo/adapter-kit";
import { ATTACHMENT_MAX_BYTES } from "@rakazo/contracts";
import { deadlineSignal, retry } from "@rakazo/core";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  storedMessageBlocks,
  withLease,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { SpeechAudio } from "./dozo-briefing-audio.js";
import { joinSpeechClips } from "./dozo-briefing-audio.js";
import { scriptOrNone, transientModel, writeScript } from "./dozo-spoken-briefing-script.js";
import { ownSpeechOrRefused, transientSpeech } from "./dozo-spoken-briefing-speech.js";
import type { SpokenBriefingDeps, SpokenBriefingWork } from "./dozo-spoken-briefing-work.js";
import {
  BRIEFING_TIMEOUT_MS,
  briefingNonce,
  CALL_ATTEMPTS,
  LEASE_TTL_MS,
  LINE_TIMEOUT_MS,
  RETRY_DELAY_MS,
  spokenBriefingJobKey,
  textOnly,
} from "./dozo-spoken-briefing-work.js";
import type { BriefingPersona } from "./dozo-spoken-briefing.prompt.js";
import { spokenBriefingPrompt } from "./dozo-spoken-briefing.prompt.js";
import { messageBlocksText } from "./runs/assembly/run-replies.prompt.js";
import { attachWorkspaceFileToThread } from "./storage/thread-artifacts.js";

// Makes and posts one briefing: the result becomes a script, each line is spoken and the clips are
// posted as one audio message (dozo-spoken-briefing.ts).

const persona = (bot: BriefingPersona) => ({
  name: bot.name,
  description: bot.description,
  instructions: bot.instructions,
});

/**
 * Makes and posts the briefing of one completed routine run, once: a run whose briefing is in its
 * chat, or that cannot have one, is done. A model or speech call is tried again within the attempt
 * while its failure is transient; a lasting failure ends it with the text only. Throws for a
 * failure elsewhere (the database, the file store), and `LeaseHeldError` while another process is
 * making it.
 */
export async function makeSpokenBriefing(
  deps: SpokenBriefingDeps,
  work: SpokenBriefingWork,
): Promise<void> {
  await withLease(deps.prisma, spokenBriefingJobKey(work.runId), { ttlMs: LEASE_TTL_MS }, (lease) =>
    make(deps, work, deadlineSignal(BRIEFING_TIMEOUT_MS, lease.signal)),
  );
}

async function make(deps: SpokenBriefingDeps, work: SpokenBriefingWork, signal: AbortSignal) {
  const { prisma, artifacts } = deps;
  // The routine may be gone (a one-time routine is deleted when its run completes): the run and
  // the co-host the job carries are all a briefing reads.
  const run = await prisma.run.findFirst({
    where: { id: work.runId, status: "completed" },
    select: {
      id: true,
      spaceId: true,
      userId: true,
      botId: true,
      threadId: true,
      thread: { select: { groupId: true } },
    },
  });
  if (!run || !artifacts || work.coHostBotId === run.botId) return;
  const done = await prisma.message.findFirst({
    where: { threadId: run.threadId, clientNonce: briefingNonce(run.id) },
    select: { id: true },
  });
  if (done) return;
  // Both bots as they are now: still the run owner's, in its Space, not archived. Only the
  // co-host's persona and voice are read, never its memory or its chats.
  const ownBot = (id: string) =>
    prisma.bot.findFirst({
      where: { id, spaceId: run.spaceId, userId: run.userId, archivedAt: null },
      select: { id: true, name: true, description: true, instructions: true, voiceId: true },
    });
  const [host, coHost] = await Promise.all([ownBot(run.botId), ownBot(work.coHostBotId)]);
  if (!host?.voiceId || !coHost?.voiceId) return;
  const replies = await prisma.message.findMany({
    where: { threadId: run.threadId, runId: run.id, role: "bot" },
    orderBy: { seq: "asc" },
    select: { id: true, blocks: true },
  });
  const result = replies
    .map((reply) => messageBlocksText(storedMessageBlocks(reply)).trim())
    .filter(Boolean)
    .join("\n\n");
  if (!result) return;
  const speech = await ownSpeechOrRefused(deps, run, signal);
  if (!speech) return;
  const delayMs = deps.retryDelayMs ?? RETRY_DELAY_MS;
  const lines = await scriptOrNone(
    () =>
      writeScript(
        deps,
        run,
        spokenBriefingPrompt({ host: persona(host), coHost: persona(coHost), result }),
        signal,
      ),
    { attempts: CALL_ATTEMPTS, delayMs, signal, retryable: transientModel },
    run.id,
  );
  if (!lines?.length) return textOnly(run.id, "no script");
  const context: AdapterContext = {
    operationId: `spoken-briefing:${run.id}`,
    traceId: `spoken-briefing:${run.id}`,
    spaceId: run.spaceId,
    userId: run.userId,
    botId: run.botId,
    signal,
  };
  const clips: SpeechAudio[] = [];
  // One line at a time: a briefing never sends the provider more than one request at once.
  for (const line of lines) {
    try {
      clips.push(
        await retry(
          () =>
            speech.provider.synthesize(
              {
                text: line.text,
                voiceId: line.speaker === "A" ? host.voiceId! : coHost.voiceId!,
                apiKey: speech.apiKey,
                model: speech.model,
                signal: deadlineSignal(LINE_TIMEOUT_MS, signal),
              },
              context,
            ),
          { attempts: CALL_ATTEMPTS, delayMs, signal, retryable: transientSpeech },
        ),
      );
    } catch (error) {
      // An account the provider refuses, an address it may not reach, a voice it lacks: lasting.
      return textOnly(run.id, "speech", error);
    }
  }
  const audio = joinSpeechClips(clips);
  if (!audio) return textOnly(run.id, "clips do not join");
  if (audio.bytes.byteLength > (deps.maxUploadSizeBytes ?? ATTACHMENT_MAX_BYTES))
    return textOnly(run.id, "too large");
  const extension = audio.mimeType === "audio/wav" ? "wav" : "mp3";
  let seq: number | undefined;
  await attachWorkspaceFileToThread(
    { prisma, artifacts, maxUploadSizeBytes: deps.maxUploadSizeBytes, events: deps.events },
    {
      spaceId: run.spaceId,
      userId: run.userId,
      botId: run.botId,
      groupId: run.thread.groupId ?? undefined,
      runId: run.id,
      filePath: `briefing.${extension}`,
      bytes: audio.bytes,
      operationId: context.operationId,
      onAttached: async (tx, artifact) => {
        const blocks = [
          {
            kind: "file" as const,
            artifactId: artifact.id,
            mimeType: artifact.mimeType,
            name: artifact.name,
            size: artifact.size,
          },
        ];
        const message = await createThreadMessageInTransaction(tx, {
          threadId: run.threadId,
          botId: run.botId,
          role: "bot",
          blocks,
          clientNonce: briefingNonce(run.id),
        });
        const event = await appendEventInTransaction(tx, {
          spaceId: run.spaceId,
          threadId: run.threadId,
          botId: run.botId,
          type: "thread.message.created",
          payload: { messageId: message.id, role: "bot", blocks },
        });
        seq = event.seq;
      },
    },
  );
  if (seq !== undefined)
    await bestEffort("spoken briefing message", deps.events.notify(run.threadId, seq));
}

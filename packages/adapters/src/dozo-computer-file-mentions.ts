import path from "node:path";
import type {
  AdapterContext,
  ArtifactStore,
  BackgroundJob,
  JobPublisher,
  SandboxProvider,
} from "@rakazo/adapter-kit";
import type { MessageBlock } from "@rakazo/contracts";
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_COUNT } from "@rakazo/contracts";
import {
  BACKGROUND_HELPER_TRIGGER,
  containsSecret,
  inferAttachmentMimeType,
  isBackgroundRunTrigger,
  messageBlockForArtifact,
} from "@rakazo/core";
import type { Prisma, PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  parseComputerMode,
  runAsSystem,
  runAsTenant,
  storedMessageBlocks,
} from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { wakeableComputerRef } from "./computers/computer-wake.js";
import { sandboxKindCapabilities } from "./computers/sandbox/sandbox-kind-capabilities.js";
import {
  outsideWorkspaceHome,
  resolveBotWorkspacePath,
} from "./computers/screens/computer-support.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import { attachWorkspaceFileToThread } from "./storage/thread-artifacts.js";

/**
 * A file a bot's reply names is attached to its chat: when a run completes, each path its
 * messages name that exists in its computer's home and is a type chat takes is posted as an
 * ordinary file message, the same one attach_file posts, so every client shows it as it shows any
 * attachment. Only a running computer is read; a stopped one is not woken to look. The run's
 * completion records a backup job in its own transaction; the attaching starts once it commits,
 * never holding the reply up, and the job runs it again only if that attempt did not finish. A
 * file already attached by the run, a hidden one, one outside the home, or one that holds a value
 * the run redacts is left out.
 */

/** Paths looked up on the computer per run; a reply naming more is mostly not about its files. */
const MENTIONED_PATHS_CHECKED = 8;
/** One attempt: every read and upload of a run's files. */
const ATTEMPT_TIMEOUT_MS = 2 * 60_000;
/** The backup job fires only once the attempt started at once is surely over. */
const BACKUP_AFTER_MS = ATTEMPT_TIMEOUT_MS + 60_000;
const JOB_ATTEMPTS = 2;

const FENCED_CODE = /```[\s\S]*?(?:```|$)/g;
const WEB_ADDRESS = /\b[a-z][a-z\d+.-]*:\/\/\S+|\bwww\.\S+/gi;
// A relative or home path: segments start with a letter, digit, _ or - (no hidden or parent
// folder), the last ends in an extension. Not preceded or followed by another path character.
const FILE_PATH =
  /(?<![\w~./@+-])((?:~\/|\.\/|\/)?(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.[a-z\d]{1,8})(?![\w/@+-])/gi;

/** Paths a reply names that could be attached, in order, without repeats. */
export function mentionedFilePaths(text: string, limit = MENTIONED_PATHS_CHECKED): string[] {
  const prose = text.replace(FENCED_CODE, " ").replace(WEB_ADDRESS, " ");
  const found = new Set<string>();
  for (const [, candidate] of prose.matchAll(FILE_PATH)) {
    if (found.size >= limit) break;
    if (!candidate || outsideWorkspaceHome(candidate)) continue;
    if (inferAttachmentMimeType(path.posix.basename(candidate))) found.add(candidate);
  }
  return [...found];
}

const blocksText = (blocks: readonly MessageBlock[]) =>
  blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("\n");

const TEXT_TYPE = /^(text\/|application\/json$)/;

/**
 * The files to attach: each path in turn that `read` finds, skipping a name already attached; at
 * most ATTACHMENT_MAX_COUNT. A text file is left out when it holds one of `secrets`, or always when
 * they are not known (null). A path `read` cannot read (most often one that is not there) is left
 * out.
 */
export async function filesToAttach(
  paths: readonly string[],
  read: (filePath: string) => Promise<Uint8Array>,
  skip: { names: Iterable<string>; secrets: string[] | null },
): Promise<Array<{ path: string; bytes: Uint8Array }>> {
  const names = new Set(skip.names);
  const files: Array<{ path: string; bytes: Uint8Array }> = [];
  for (const filePath of paths) {
    if (files.length >= ATTACHMENT_MAX_COUNT) break;
    const name = path.posix.basename(filePath);
    if (names.has(name)) continue;
    const text = TEXT_TYPE.test(inferAttachmentMimeType(name) ?? "");
    if (text && !skip.secrets) continue;
    let bytes: Uint8Array;
    try {
      bytes = await read(filePath);
    } catch (error) {
      getLogger().info("named file not attached", {
        reason: error instanceof Error ? error.name : "unreadable",
      });
      continue;
    }
    if (text && containsSecret(new TextDecoder().decode(bytes), skip.secrets ?? [])) continue;
    names.add(name);
    files.push({ path: filePath, bytes });
  }
  return files;
}

/** What attaching a run's files reads and writes. */
export type FileMentionsDeps = {
  prisma: PrismaClient;
  sandbox: Pick<SandboxProvider, "readFile">;
  artifacts: ArtifactStore;
  events: Pick<ThreadEvents, "notify" | "publishSpaceChange">;
  maxUploadSizeBytes?: number;
};

/** The run, and the computer it ran with, whose named files are attached. */
export type FileMentionsWork = { runId: string; computerId: string };

export const fileMentionsJobKey = (runId: string) => `chat.file-mentions:${runId}`;

function fileMentionsJob(work: FileMentionsWork, availableAt: Date): BackgroundJob {
  return {
    name: "chat.file-mentions",
    payload: work,
    availableAt,
    replaceKey: fileMentionsJobKey(work.runId),
    maxAttempts: JOB_ATTEMPTS,
  };
}

/**
 * Attaches the files a completed run's messages name, once: a file a run already attached is
 * skipped by name, and each message is keyed by run and path, so a second attempt writes nothing
 * twice. Reads nothing from a computer that is not running, or that is the user's own machine.
 */
export async function attachNamedFiles(
  deps: FileMentionsDeps,
  work: FileMentionsWork,
  secrets: string[] | null,
): Promise<void> {
  const { prisma } = deps;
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
  if (!run) return;
  const computer = await prisma.computer.findUnique({
    where: { id: work.computerId },
    select: { id: true, homeKey: true, kind: true, providerRef: true, state: true, scope: true },
  });
  if (
    computer?.state !== "running" ||
    !computer.providerRef ||
    sandboxKindCapabilities(computer.kind).runsOnUserMachine
  )
    return;
  const replies = await prisma.message.findMany({
    where: { threadId: run.threadId, runId: run.id, role: "bot" },
    orderBy: { seq: "asc" },
    select: { id: true, blocks: true },
  });
  const paths = mentionedFilePaths(blocksText(replies.flatMap(storedMessageBlocks)));
  if (paths.length === 0) return;
  const attached = await prisma.artifact.findMany({
    where: { runId: run.id },
    select: { name: true },
  });
  const operationId = `computer-file-mentions:${run.id}`;
  const context: AdapterContext = {
    operationId,
    traceId: operationId,
    spaceId: run.spaceId,
    userId: run.userId,
    botId: run.botId,
    signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
  };
  const ref = await wakeableComputerRef(prisma, computer);
  const mode = parseComputerMode(computer.scope);
  const maxBytes = deps.maxUploadSizeBytes ?? ATTACHMENT_MAX_BYTES;
  const files = await filesToAttach(
    paths,
    (filePath) =>
      deps.sandbox.readFile(ref, resolveBotWorkspacePath(mode, run.botId, filePath), context, {
        maxBytes,
      }),
    { names: attached.map((artifact) => artifact.name), secrets },
  );
  for (const file of files) {
    let seq = 0;
    const attachedFile = attachWorkspaceFileToThread(deps, {
      spaceId: run.spaceId,
      userId: run.userId,
      botId: run.botId,
      groupId: run.thread.groupId ?? undefined,
      runId: run.id,
      filePath: file.path,
      bytes: file.bytes,
      operationId,
      onAttached: async (tx, artifact) => {
        const blocks = [messageBlockForArtifact(artifact)];
        const message = await createThreadMessageInTransaction(tx, {
          threadId: run.threadId,
          botId: run.botId,
          role: "bot",
          blocks,
          clientNonce: `dozo-file-mention:${run.id}:${file.path}`,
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
    });
    // One file that cannot be attached leaves the others.
    if (!(await bestEffort("attach a file a reply names", attachedFile))) continue;
    await bestEffort("file mention message", deps.events.notify(run.threadId, seq));
  }
}

/** The attempt started at once: done, its backup job goes; a failure moves the job to now. */
async function startNow(
  deps: FileMentionsDeps,
  jobs: Pick<JobPublisher, "enqueue" | "cancel">,
  work: FileMentionsWork,
  secrets: string[],
) {
  try {
    await attachNamedFiles(deps, work, secrets);
  } catch (error) {
    await jobs.enqueue(fileMentionsJob(work, new Date()));
    throw error;
  }
  await jobs.cancel(fileMentionsJobKey(work.runId));
}

const begin = (work: Promise<void>) => {
  void bestEffort("attach files a reply names", work);
};

/**
 * Called just before a run's completion is written, with its final reply. A run whose reply is a
 * chat's (not a background helper's, a request from another bot's or a messaging app's), whose
 * bot has a computer that is not the user's own machine, and whose messages may name a file, gets
 * `finalize`, which records the backup job in the completion's transaction, and `start`, which
 * starts the attaching in this process once that commits. Any other run gets nothing.
 */
export function dozoComputerFileMentions(ctx: RunContext, finalBlocks: readonly MessageBlock[]) {
  const { deps, run, bot } = ctx;
  const computer = bot.computer;
  const artifacts = deps.artifacts;
  if (
    !computer ||
    !artifacts ||
    sandboxKindCapabilities(computer.kind).runsOnUserMachine ||
    isBackgroundRunTrigger(run.trigger) ||
    run.trigger === "bot_message" ||
    run.trigger === BACKGROUND_HELPER_TRIGGER ||
    ctx.source.messagingChannelRun ||
    (!ctx.state.reply.publishedMidTurnUserMessage &&
      mentionedFilePaths(blocksText(finalBlocks)).length === 0)
  )
    return undefined;
  const work = { runId: run.id, computerId: computer.id };
  const fileDeps: FileMentionsDeps = {
    prisma: deps.prisma,
    sandbox: deps.sandbox,
    artifacts,
    events: deps.events,
    maxUploadSizeBytes: deps.maxUploadSizeBytes,
  };
  return {
    finalize: {
      dozoInTransaction: async (tx: Prisma.TransactionClient) => {
        await deps.jobs.enqueueIn(
          tx,
          fileMentionsJob(work, new Date(Date.now() + BACKUP_AFTER_MS)),
        );
      },
    },
    start: (started = begin) => started(startNow(fileDeps, deps.jobs, work, ctx.secrets)),
  };
}

/** The backup job: attaches what the attempt started at once did not. The run's secrets are gone. */
export function dozoFileMentionsJob(deps: FileMentionsDeps) {
  return async (work: FileMentionsWork) => {
    const owner = await runAsSystem("find the run whose named files are attached", () =>
      deps.prisma.run.findUnique({
        where: { id: work.runId },
        select: { spaceId: true, userId: true },
      }),
    );
    if (owner) await runAsTenant(owner, () => attachNamedFiles(deps, work, null));
  };
}

import path from "node:path";
import type { AdapterContext, ArtifactStore, ComputerRef } from "@rakazo/adapter-kit";
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_COUNT } from "@rakazo/contracts";
import {
  BACKGROUND_HELPER_TRIGGER,
  containsSecret,
  inferAttachmentMimeType,
  isBackgroundRunTrigger,
  messageBlockForArtifact,
} from "@rakazo/core";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  storedMessageBlocks,
} from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import {
  outsideWorkspaceHome,
  resolveBotWorkspacePath,
} from "./computers/screens/computer-support.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import { attachWorkspaceFileToThread } from "./storage/thread-artifacts.js";

/**
 * A file a bot's reply names is attached to its chat: when a run that used its computer completes,
 * each path its messages name that exists in the bot's home and is a type chat takes is posted as an
 * ordinary file message, the same one attach_file posts, so every client shows it as it shows any
 * attachment. It starts after the reply is committed and never holds it up. A file the run already
 * attached, a hidden one, one outside the home, or one that holds a value the run redacts is left
 * out.
 */

/** Paths looked up on the computer per run; a reply naming more is mostly not about its files. */
const MENTIONED_PATHS_CHECKED = 8;
const READ_TIMEOUT_MS = 60_000;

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

const TEXT_TYPE = /^(text\/|application\/json$)/;

/**
 * The files to attach: each path in turn that `read` finds, skipping a name already attached and
 * a text file that holds a redacted value; at most ATTACHMENT_MAX_COUNT. A path `read` cannot
 * read (most often one that is not there) is left out.
 */
export async function filesToAttach(
  paths: readonly string[],
  read: (filePath: string) => Promise<Uint8Array>,
  skip: { names: Iterable<string>; secrets: string[] },
): Promise<Array<{ path: string; bytes: Uint8Array }>> {
  const names = new Set(skip.names);
  const files: Array<{ path: string; bytes: Uint8Array }> = [];
  for (const filePath of paths) {
    if (files.length >= ATTACHMENT_MAX_COUNT) break;
    const name = path.posix.basename(filePath);
    if (names.has(name)) continue;
    let bytes: Uint8Array;
    try {
      bytes = await read(filePath);
    } catch (error) {
      getLogger().info("named file not attached", {
        reason: error instanceof Error ? error.name : "unreadable",
      });
      continue;
    }
    if (
      TEXT_TYPE.test(inferAttachmentMimeType(name) ?? "") &&
      containsSecret(new TextDecoder().decode(bytes), skip.secrets)
    )
      continue;
    names.add(name);
    files.push({ path: filePath, bytes });
  }
  return files;
}

const begin = (work: Promise<void>) => {
  void bestEffort("attach files a reply names", work);
};

/**
 * Called after a run's completion commits. Starts the lookup in this process and returns at once;
 * a run that did not use its computer, or whose reply is not a chat's (a background helper, a
 * request from another bot, a messaging app), costs nothing.
 */
export function dozoComputerFilesAfterRun(ctx: RunContext, start = begin): void {
  const { deps, run, computer } = ctx;
  const ref = computer.lazy.ready;
  if (
    !ref ||
    computer.hostEnvironment ||
    !deps.artifacts ||
    isBackgroundRunTrigger(run.trigger) ||
    run.trigger === "bot_message" ||
    run.trigger === BACKGROUND_HELPER_TRIGGER ||
    ctx.source.messagingChannelRun
  )
    return;
  start(attachMentionedFiles(ctx, ref, deps.artifacts));
}

async function attachMentionedFiles(ctx: RunContext, ref: ComputerRef, artifacts: ArtifactStore) {
  const { deps, run, bot, thread } = ctx;
  const replies = await deps.prisma.message.findMany({
    where: { threadId: run.threadId, runId: run.id, role: "bot" },
    orderBy: { seq: "asc" },
    select: { id: true, blocks: true },
  });
  const text = replies
    .flatMap((reply) => storedMessageBlocks(reply))
    .flatMap((block) => (block.kind === "text" ? [block.text] : []))
    .join("\n");
  const paths = mentionedFilePaths(text);
  if (paths.length === 0) return;
  const attached = await deps.prisma.artifact.findMany({
    where: { runId: run.id },
    select: { name: true },
  });
  const operationId = `computer-file-mentions:${run.id}`;
  const context: AdapterContext = {
    operationId,
    traceId: operationId,
    spaceId: run.spaceId,
    userId: run.userId,
    botId: bot.id,
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  };
  const maxBytes = deps.maxUploadSizeBytes ?? ATTACHMENT_MAX_BYTES;
  const files = await filesToAttach(
    paths,
    (filePath) =>
      deps.sandbox.readFile(
        ref,
        resolveBotWorkspacePath(ctx.computer.mode, bot.id, filePath),
        context,
        { maxBytes },
      ),
    { names: attached.map((artifact) => artifact.name), secrets: ctx.secrets },
  );
  for (const file of files) {
    let seq = 0;
    const attachedFile = attachWorkspaceFileToThread(
      {
        prisma: deps.prisma,
        artifacts,
        maxUploadSizeBytes: deps.maxUploadSizeBytes,
        events: deps.events,
      },
      {
        spaceId: run.spaceId,
        userId: run.userId,
        botId: bot.id,
        groupId: thread.groupId ?? undefined,
        runId: run.id,
        filePath: file.path,
        bytes: file.bytes,
        operationId,
        onAttached: async (tx, artifact) => {
          const blocks = [messageBlockForArtifact(artifact)];
          const message = await createThreadMessageInTransaction(tx, {
            threadId: run.threadId,
            botId: bot.id,
            role: "bot",
            blocks,
            // A second attempt for the same run and path writes nothing.
            clientNonce: `dozo-file-mention:${run.id}:${file.path}`,
          });
          const event = await appendEventInTransaction(tx, {
            spaceId: run.spaceId,
            threadId: run.threadId,
            botId: bot.id,
            type: "thread.message.created",
            payload: { messageId: message.id, role: "bot", blocks },
          });
          seq = event.seq;
        },
      },
    );
    // One file that cannot be attached leaves the others.
    if (!(await bestEffort("attach a file a reply names", attachedFile))) continue;
    await bestEffort("file mention message", deps.events.notify(run.threadId, seq));
  }
}

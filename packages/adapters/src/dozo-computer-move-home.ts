// How a bot-file move reaches a computer's home: through the running computer, or on the server.
import type { AdapterContext, PortableFile, SandboxProvider } from "@rakazo/adapter-kit";
import { retry } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { removeComputerWorkspaceDirectories } from "./computers/computer-workspace.js";
import { toComputerRef } from "./computers/screens/computer-support.js";
import { unlinkContained, verifyFiles, writeContained } from "./dozo-computer-move-files.js";
import type { ComputerMoveDeps, Entry, MovingComputer } from "./dozo-computer-move-types.js";
import { BotFilesNotMovedError } from "./dozo-computer-move-types.js";
import { removeAgentHomeFolders, resolveAgentHomePath } from "./storage/home.js";

/** What a stopped computer's `maintenanceId` says while a switch edits its home. */
export const holdId = (botId: string) => `dozo-move:${botId}`;

const REMOVE_BATCH = 200;
const PROFILE_BUSY_ATTEMPTS = 3;
const PROFILE_BUSY_RETRY_MS = 1_000;

interface HomeAccess {
  root: string;
  releaseScreen(): Promise<void>;
  write(file: PortableFile): Promise<void>;
  verify(files: ReadonlyArray<{ path: string; size: number }>): Promise<void>;
  removeFiles(paths: readonly string[]): Promise<void>;
  removeEntries(entries: readonly Entry[]): Promise<void>;
}

/**
 * A computer's home for the move: a running one is changed through the computer itself, since
 * its bots could swap a folder for a link under the server; a stopped one, idle ones included
 * (`suspended`), is changed on the server while its `maintenanceId` keeps it from starting
 * (`provisionComputer` refuses a held computer). A computer starting or stopping refuses.
 */
export async function openHome(
  deps: ComputerMoveDeps,
  computer: MovingComputer,
  botId: string,
  context: AdapterContext,
  held: MovingComputer[],
): Promise<HomeAccess> {
  const root = resolveAgentHomePath(deps.home, computer.homeKey, deps.dataDir);
  const current = await deps.prisma.computer.findUniqueOrThrow({
    where: { id: computer.id },
    select: { state: true, providerRef: true },
  });
  if (current.state === "running" && current.providerRef) {
    return runningHome(deps, { ...computer, providerRef: current.providerRef }, root, context);
  }
  const claimed = await deps.prisma.computer.updateMany({
    where: { id: computer.id, state: { in: ["stopped", "suspended"] }, maintenanceId: null },
    data: { maintenanceId: holdId(botId) },
  });
  if (claimed.count !== 1) throw new BotFilesNotMovedError();
  held.push(computer);
  return stoppedHome(deps, computer, root);
}

export async function releaseHolds(prisma: PrismaClient, botId: string, held: MovingComputer[]) {
  for (const computer of held) {
    await bestEffort(
      "release a computer the move held",
      prisma.computer.updateMany({
        where: { id: computer.id, maintenanceId: holdId(botId) },
        data: { maintenanceId: null },
      }),
    );
  }
}

function runningHome(
  deps: ComputerMoveDeps,
  computer: MovingComputer,
  root: string,
  context: AdapterContext,
): HomeAccess {
  const ref = toComputerRef(computer);
  return {
    root,
    releaseScreen: async () => {
      // The bot's browser holds its profile open; it is not running, so nothing is lost.
      if (computer.scope === "team") await deps.sandbox.releaseScreen?.(ref, context);
    },
    write: (file) => deps.sandbox.writeFile(ref, file, context),
    verify: (files) => verifyFiles(root, files),
    removeFiles: async (paths) => {
      for (let start = 0; start < paths.length; start += REMOVE_BATCH) {
        await run(
          deps.sandbox,
          ref,
          ["rm", "-f", "--", ...paths.slice(start, start + REMOVE_BATCH)],
          context,
        );
      }
    },
    removeEntries: async (entries) => {
      for (const [parent, name] of entries) {
        // Only a Team Computer's folders are removed while it runs; an Own computer is stopped.
        if (parent === "") throw new BotFilesNotMovedError();
        await retry(
          () => removeComputerWorkspaceDirectories(deps.sandbox, ref, parent, [name], context),
          {
            attempts: PROFILE_BUSY_ATTEMPTS,
            delayMs: PROFILE_BUSY_RETRY_MS,
            // Chromium's helpers can hold the profile's databases open briefly after the stop.
            retryable: (error) =>
              error instanceof Error && error.message.includes("Device or resource busy"),
            signal: context.signal,
          },
        );
      }
    },
  };
}

/**
 * The server's side of a stopped home. Nothing else writes it meanwhile: the hold keeps the
 * computer from starting, and for a computer that works in the server's home the store only
 * records revisions there (`checkpointComputerWorkspace`), it never swaps the folder.
 */
function stoppedHome(deps: ComputerMoveDeps, computer: MovingComputer, root: string): HomeAccess {
  return {
    root,
    releaseScreen: async () => {},
    write: (file) => writeContained(root, file),
    verify: (files) => verifyFiles(root, files),
    removeFiles: async (paths) => {
      for (const relative of paths) await unlinkContained(root, relative);
    },
    removeEntries: async (entries) => {
      for (const [parent, name] of entries) {
        await removeAgentHomeFolders(deps.home, computer.homeKey, parent, [name], deps.dataDir);
      }
    },
  };
}

async function run(
  sandbox: SandboxProvider,
  ref: ReturnType<typeof toComputerRef>,
  argv: string[],
  context: AdapterContext,
) {
  let exitCode: number | undefined;
  let stderr = "";
  for await (const event of sandbox.execute(ref, { argv, cwd: "." }, context)) {
    if (event.type === "stderr") stderr += event.data;
    if (event.type === "exit") exitCode = event.code;
  }
  if (exitCode !== 0) throw new Error(`command failed: ${stderr.trim()}`);
}

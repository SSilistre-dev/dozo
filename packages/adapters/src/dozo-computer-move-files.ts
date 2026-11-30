// The server-side file work of a bot-file move: the size check and writes that stay inside a home.
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { PortableFile } from "@rakazo/adapter-kit";
import { BotFilesNotMovedError, MAX_MOVED_FILE_BYTES } from "./dozo-computer-move-types.js";
import {
  shouldSkipPortableWorkspaceFile,
  WORKSPACE_SAVE_LIMITS,
} from "./storage/workspace-save-policy.js";

/** The most entries and folder depth the size check walks; a bigger tree refuses the switch. */
const MAX_SCANNED_ENTRIES = WORKSPACE_SAVE_LIMITS.maxFiles;
const MAX_SCANNED_DEPTH = 64;

/**
 * The files the move would carry that are over the limit, by their path in the bot's folder or
 * profile, read from the sizes alone before anything is copied. Walks as the export does: links
 * inside the folder are followed, each folder once, and links out of it and anything but files
 * and folders are passed. Other bots can write the folder, so the walk is bounded: a tree past
 * the entry or depth limit refuses the switch, and a switch that stops waiting stops it.
 */
export async function largeFiles(
  root: string,
  botId: string,
  scope: string,
  profile: string,
  signal: AbortSignal,
) {
  const large: string[] = [];
  const visited = new Set<string>();
  let entries = 0;
  const walk = async (
    top: string,
    directory: string,
    relative: string,
    policy: string,
    skipHidden: boolean,
    depth: number,
  ) => {
    if (visited.has(directory)) return;
    visited.add(directory);
    if (depth > MAX_SCANNED_DEPTH) throw new BotFilesNotMovedError();
    for (const entry of await readdir(directory)) {
      signal.throwIfAborted();
      if (++entries > MAX_SCANNED_ENTRIES) throw new BotFilesNotMovedError();
      const shown = path.posix.join(relative, entry);
      if (skipHidden && !relative && entry.startsWith(".")) continue;
      const full = await realpath(path.join(directory, entry)).catch(absentPath);
      if (!full?.startsWith(`${top}${path.sep}`)) continue;
      const info = await stat(full);
      if (shouldSkipPortableWorkspaceFile(path.posix.join(policy, shown), info.isDirectory())) {
        continue;
      }
      if (info.isDirectory()) await walk(top, full, shown, policy, false, depth + 1);
      else if (info.isFile() && info.size > MAX_MOVED_FILE_BYTES) large.push(shown);
    }
  };
  const base = await realpath(root).catch(absentPath);
  if (!base) return large;
  for (const [directory, policy, skipHidden] of [
    [scope === "team" ? `bots/${botId}` : "", "", scope !== "team"],
    [`.browser-profiles/${profile}`, `.browser-profiles/${profile}`, false],
  ] as const) {
    // As the export: a folder that is itself a link is not followed.
    const expected = path.join(base, directory);
    const top = await realpath(expected).catch(absentPath);
    if (top === expected && (await stat(top)).isDirectory()) {
      await walk(top, top, "", policy, skipHidden, 0);
    }
  }
  return large;
}

/**
 * What a path that is gone, is not a folder where one was expected, or loops through links
 * answers: null. Any other error (permissions, I/O) is not "nothing there" and reaches the caller.
 */
export function absentPath(error: NodeJS.ErrnoException): null {
  if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code ?? "")) return null;
  throw error;
}

/** Each copied file is on the computer whole: a regular file of the size that was read. */
export async function verifyFiles(
  root: string,
  files: ReadonlyArray<{ path: string; size: number }>,
) {
  for (const file of files) {
    const info = await lstat(path.join(root, file.path)).catch(absentPath);
    if (!info?.isFile() || info.size !== file.size) {
      throw new Error(`moved file did not arrive: ${file.path}`);
    }
  }
}

/** Where `relative` goes under `root`, its folders made where missing; a link or a file on the way refuses. */
async function containedPath(root: string, relative: string) {
  await mkdir(root, { recursive: true });
  let directory = root;
  for (const part of path.posix.dirname(relative).split("/")) {
    if (part === ".") continue;
    directory = path.join(directory, part);
    const info = await lstat(directory).catch(absentPath);
    if (info?.isDirectory()) continue;
    if (info) throw new Error("path escapes the home");
    await mkdir(directory);
  }
  return path.join(directory, path.posix.basename(relative));
}

export async function writeContained(root: string, file: PortableFile) {
  const handle = await open(
    await containedPath(root, file.path),
    constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
    file.executable ? 0o755 : 0o644,
  );
  try {
    await handle.writeFile(file.content);
  } finally {
    await handle.close();
  }
}

/** A link in the file's place is removed, never followed. */
export async function unlinkContained(root: string, relative: string) {
  await rm(await containedPath(root, relative), { force: true });
}

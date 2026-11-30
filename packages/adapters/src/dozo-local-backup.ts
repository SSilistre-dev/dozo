import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, realpathSync } from "node:fs";
import { lstat, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  SEALED_MIN_PASSWORD_LENGTH,
  SEALED_OPEN_MIN_PASSWORD_LENGTH,
} from "@rakazo/core/dozo-sealed-file";
import type { BackupEntry } from "./dozo-local-backup-format.js";
import {
  BackupFormatError,
  DEFAULT_KDF,
  safeEntryPath,
  writeBackup,
} from "./dozo-local-backup-format.js";
import { restore } from "./dozo-local-backup-restore.js";
import type { BackupIo, Manifest } from "./dozo-local-backup-shared.js";
import { BackupRefused, DUMP, FOLDERS, MANIFEST } from "./dozo-local-backup-shared.js";
import {
  DATABASE,
  exists,
  LocalRefused,
  ownerPassword,
  pgTool,
  readLine,
  secretsFile,
  serverVersion,
  UsageError,
  withPostgres,
} from "./dozo-local-postgres.js";

export type { BackupIo } from "./dozo-local-backup-shared.js";

/**
 * Backs up and restores a local server's whole folder as one password-sealed file: the database
 * (a `pg_dump`), the server's files (`data/`), the secrets file with the encryption keys, and the
 * relay agent's keys (`relay/`). It ships in the server bundle (entrypoint `backup`) and runs with
 * the bundle's Node and Postgres. Commands, output and exit codes: `dozo/server-bundle/README.md`,
 * "Backup and restore".
 */

const USAGE = 64;
const FAILED = 2;

/** A new backup takes the longer password; a restore still opens one sealed with a shorter one. */
async function readPassword(stdin: NodeJS.ReadableStream, min: number): Promise<string> {
  const line = await readLine(stdin);
  if (line !== undefined && line.length >= min) return line;
  throw new UsageError(`give a password of at least ${min} characters on standard input`);
}

async function* tree(home: string, relative: string): AsyncGenerator<BackupEntry> {
  const full = path.join(home, relative);
  const info = await lstat(full).catch((error) => {
    if ((error as { code?: string }).code === "ENOENT") return undefined;
    throw error;
  });
  if (!info) return;
  try {
    safeEntryPath(relative);
  } catch {
    throw new Error(`${relative}: this file name cannot be stored in a backup; rename it`);
  }
  if (info.isFile()) {
    yield {
      path: relative,
      kind: "file",
      size: info.size,
      mode: info.mode,
      open: () => createReadStream(full),
    };
    return;
  }
  // Links and other special files are left out: a link could reach outside the folder.
  if (!info.isDirectory()) return;
  yield { path: relative, kind: "dir" };
  const names = (await readdir(full)).sort();
  for (const name of names) yield* tree(home, `${relative}/${name}`);
}

async function create(file: string, home: string, password: string, io: BackupIo) {
  const secrets = await secretsFile(home);
  const pgdata = path.join(home, "pgdata");
  if (!secrets || !(await exists(path.join(pgdata, "PG_VERSION")))) {
    throw new BackupRefused("no-server", "This folder has no Dozo server to back up.");
  }
  const work = await mkdtemp(path.join(home, "backup-"));
  const partial = `${path.resolve(file)}.${randomBytes(4).toString("hex")}.partial`;
  try {
    const dump = path.join(work, DUMP);
    const owner = await ownerPassword(path.join(home, secrets));
    const migrations = await withPostgres(io.pgBin, pgdata, owner, async (pg) => {
      await pgTool(pg, "pg_dump", ["-d", DATABASE, "-Fc", "-f", dump]);
      const names = await pgTool(pg, "psql", [
        "-d",
        DATABASE,
        "-Atc",
        "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1",
      ]);
      return names.split("\n").filter(Boolean);
    });
    const manifest: Manifest = {
      format: 1,
      createdAt: new Date().toISOString(),
      server: await serverVersion(io.serverDir),
      migrations,
    };
    await writeFile(path.join(work, MANIFEST), JSON.stringify(manifest));
    async function* entries(): AsyncGenerator<BackupEntry> {
      yield* tree(work, MANIFEST);
      yield* tree(home, secrets as string);
      yield* tree(work, DUMP);
      for (const folder of FOLDERS) yield* tree(home, folder);
    }
    const out = createWriteStream(partial, { flags: "wx", mode: 0o600 });
    await writeBackup(entries(), password, out, io.kdf ?? DEFAULT_KDF);
    await rename(partial, file);
    io.write(JSON.stringify({ created: path.resolve(file), server: manifest.server }));
  } finally {
    await rm(partial, { force: true });
    await rm(work, { recursive: true, force: true });
  }
}

/** Runs one command and returns the exit code: 0 done, 2 failed, 64 usage error. */
export async function localBackupMain(argv: string[], io: BackupIo): Promise<number> {
  try {
    const { positionals, values } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { home: { type: "string" } },
    });
    const [command, file] = positionals;
    if ((command !== "create" && command !== "restore") || !file || positionals.length !== 2) {
      throw new UsageError("usage: backup create|restore <file> --home <server folder>");
    }
    if (!values.home) throw new UsageError("--home <server folder> is required");
    const home = path.resolve(values.home);
    const password = await readPassword(
      io.stdin,
      command === "create" ? SEALED_MIN_PASSWORD_LENGTH : SEALED_OPEN_MIN_PASSWORD_LENGTH,
    );
    if (command === "create") await create(file, home, password, io);
    else await restore(file, home, password, io);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      io.write(JSON.stringify({ error: error.message, reason: "usage" }));
      return USAGE;
    }
    const reason =
      error instanceof LocalRefused || error instanceof BackupFormatError ? error.reason : "failed";
    io.write(JSON.stringify({ error: (error as Error).message, reason }));
    return FAILED;
  }
}

/** The command as a process: arguments, environment and streams from `proc`. */
export function localBackupProcess(
  proc: Pick<NodeJS.Process, "argv" | "env" | "stdin" | "stdout">,
  here = import.meta.url,
): Promise<number> {
  // In the bundle this file sits in the server folder, and Postgres in `../../postgres/bin`.
  const serverDir = proc.env.DOZO_SERVER_DIR ?? path.dirname(fileURLToPath(here));
  return localBackupMain(proc.argv.slice(2), {
    write: (line) => proc.stdout.write(`${line}\n`),
    stdin: proc.stdin,
    serverDir,
    pgBin: proc.env.DOZO_PG_BIN ?? path.join(serverDir, "..", "..", "postgres", "bin"),
  });
}

// By real path: Node loads the module by its real path, and macOS's temporary folder (and any
// folder reached through a link) is not.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
  process.exitCode = await localBackupProcess(process);

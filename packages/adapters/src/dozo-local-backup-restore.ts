// Restoring a backup into a new installation: the database is loaded aside, then moved in.
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { extractBackup } from "./dozo-local-backup-format.js";
import type { BackupIo, Manifest } from "./dozo-local-backup-shared.js";
import { BackupRefused, DUMP, FOLDERS, MANIFEST } from "./dozo-local-backup-shared.js";
import {
  DATABASE,
  exe,
  exists,
  ownerPassword,
  pgTool,
  run,
  SECRETS_FILES,
  secretsFile,
  withPostgres,
} from "./dozo-local-postgres.js";

async function knownMigrations(serverDir: string): Promise<Set<string>> {
  const folder = path.join(serverDir, "packages/db/prisma/migrations");
  const entries = await readdir(folder, { withFileTypes: true });
  return new Set(entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name));
}

async function emptyOrMissing(folder: string): Promise<boolean> {
  try {
    return (await readdir(folder)).length === 0;
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return true;
    throw error;
  }
}

export async function restore(file: string, home: string, password: string, io: BackupIo) {
  if (
    (await exists(path.join(home, "pgdata"))) ||
    !(await emptyOrMissing(path.join(home, "data")))
  ) {
    throw new BackupRefused(
      "not-empty",
      "This Dozo already has data. Restore into a new installation.",
    );
  }
  await mkdir(home, { recursive: true, mode: 0o700 });
  const known = await knownMigrations(io.serverDir);
  const work = await mkdtemp(path.join(home, "restore-"));
  try {
    let manifest: Manifest | undefined;
    // The manifest comes first: a newer backup is refused before the rest is read.
    await extractBackup(
      createReadStream(file),
      password,
      path.join(work, "files"),
      async (entry) => {
        if (entry !== MANIFEST || manifest) return;
        const text = await readFile(path.join(work, "files", MANIFEST), "utf8");
        try {
          manifest = JSON.parse(text);
        } catch {
          manifest = undefined;
        }
        if (manifest?.format !== 1 || !Array.isArray(manifest?.migrations)) {
          throw new BackupRefused("no-backup-data", "The backup has no description of itself.");
        }
        if (manifest.migrations.some((name) => !known.has(name))) {
          throw new BackupRefused(
            "newer",
            "This backup is from a newer Dozo. Update Dozo, then restore it.",
          );
        }
      },
    );
    const files = path.join(work, "files");
    const secrets = await secretsFile(files);
    if (!manifest || !secrets || !(await exists(path.join(files, DUMP)))) {
      throw new BackupRefused("no-backup-data", "The backup is missing the database or secrets.");
    }
    const owner = await ownerPassword(path.join(files, secrets));
    const pgdata = path.join(work, "pgdata");
    const pwfile = path.join(work, "pwfile");
    await writeFile(pwfile, owner, { mode: 0o600 });
    await run(path.join(io.pgBin, exe("initdb")), [
      "-D",
      pgdata,
      "-U",
      DATABASE,
      `--pwfile=${pwfile}`,
      "-A",
      "scram-sha-256",
      "-E",
      "UTF8",
      "--locale=C",
    ]);
    await rm(pwfile);
    await withPostgres(io.pgBin, pgdata, owner, async (pg) => {
      await pgTool(pg, "createdb", [DATABASE]);
      // Roles are not in a dump: the grants and policies in it name this one. The next start's
      // migration gives it its login and password, as on a first start.
      await pgTool(pg, "psql", [
        "-d",
        DATABASE,
        "-v",
        "ON_ERROR_STOP=1",
        "-c",
        "CREATE ROLE rakazo_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE",
      ]);
      await pgTool(pg, "pg_restore", [
        "-d",
        DATABASE,
        "--exit-on-error",
        "--single-transaction",
        path.join(files, DUMP),
      ]);
    });
    // Everything is checked and the database loaded. Move it in, the database first: if an app
    // started on the folder meanwhile, that fails and nothing of the target has changed. The
    // secrets go last, so the target's own stay until the rest is in place.
    if (await exists(path.join(home, "pgdata"))) {
      throw new BackupRefused(
        "not-empty",
        "This Dozo already has data. Restore into a new installation.",
      );
    }
    await rename(pgdata, path.join(home, "pgdata"));
    for (const folder of FOLDERS) {
      if (!(await exists(path.join(files, folder)))) continue;
      if (await exists(path.join(home, folder))) await removeEmptyOrRefuse(path.join(home, folder));
      await rename(path.join(files, folder), path.join(home, folder));
    }
    for (const name of SECRETS_FILES) await rm(path.join(home, name), { force: true });
    await rename(path.join(files, secrets), path.join(home, secrets));
    const pending = [...known].some((name) => !manifest?.migrations.includes(name));
    io.write(
      JSON.stringify({ restored: path.resolve(file), server: manifest.server, migrate: pending }),
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** `relay/` of a new installation may hold keys made on its first start; `data/` was checked. */
async function removeEmptyOrRefuse(folder: string) {
  if (path.basename(folder) === "relay") return rm(folder, { recursive: true, force: true });
  await rmdir(folder);
}

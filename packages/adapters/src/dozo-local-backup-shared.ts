// What the backup's create and restore share: the folders and files in a backup and its refusals.
import type { Kdf } from "./dozo-local-backup-format.js";
import { LocalRefused } from "./dozo-local-postgres.js";

export const FOLDERS = ["data", "relay"];
export const MANIFEST = "backup.json";
export const DUMP = "database.dump";

export type BackupIo = {
  write(line: string): void;
  stdin: NodeJS.ReadableStream;
  /** The installed bundle's server folder: its version and its migrations. */
  serverDir: string;
  /** Postgres's `bin/` folder from the same bundle. */
  pgBin: string;
  kdf?: Kdf;
};

export type Manifest = { format: 1; createdAt: string; server: string; migrations: string[] };

/** A refusal the person can act on, with a stable reason the app can switch on. */
export class BackupRefused extends LocalRefused<
  "newer" | "not-empty" | "no-server" | "no-backup-data"
> {}

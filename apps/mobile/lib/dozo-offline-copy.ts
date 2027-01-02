import type { LocalDbConnection } from "./cache/local-db";

/**
 * Earlier builds kept the offline copy in expo-sqlite's default directory; it lives in the cache
 * directory now. The caller deletes the old file either way, so its entries move over first, or the
 * first start after an update shows no chats until the server answers.
 *
 * Entries keep their scope: another account or server still finds nothing. It happens once: a file
 * whose delete failed must not bring back what a sign-out has cleared since. Any failure leaves the
 * copy as it is.
 */
export function dozoCarryOldCopy(
  db: LocalDbConnection,
  oldDirectory: string | undefined,
  name: string,
): void {
  if (!oldDirectory) return;
  try {
    if (db.getFirstSync<{ user_version: number }>("PRAGMA user_version")?.user_version) return;
    db.execSync("PRAGMA user_version = 1");
    if (db.getFirstSync("SELECT 1 FROM cache_entries LIMIT 1")) return;
    db.runSync("ATTACH DATABASE ? AS old_copy", `${oldDirectory}/${name}`);
    try {
      db.execSync(
        `INSERT INTO cache_entries (scope, kind, cache_key, payload, byte_size, updated_at)
         SELECT scope, kind, cache_key, payload, byte_size, updated_at FROM old_copy.cache_entries`,
      );
    } finally {
      db.execSync("DETACH DATABASE old_copy");
    }
  } catch {
    // The server fills an empty copy, as on a new install.
  }
}

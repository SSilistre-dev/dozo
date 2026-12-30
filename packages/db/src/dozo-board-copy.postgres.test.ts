import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { migrateBoardsToCollections } from "./artifacts/migrate-boards-to-collections.js";
import { createDb } from "./database/client.js";
import { heldBackMigrations } from "./database/deferred-migrations.js";
import { asSystem } from "./database/row-security.js";

const owner = process.env.DATABASE_MIGRATION_URL;
const postgres = process.env.VERIFY_DATABASE === "1" && owner ? describe : describe.skip;
const migrations = new URL("../prisma/migrations/", import.meta.url);
const sql = (name: string) => readFileSync(new URL(`${name}/migration.sql`, migrations), "utf8");
const track = "20270316005958_dozo_board_copy";
const finish = "20270316005959_dozo_finish_board_copy";
const drop = "20270316010000_drop_legacy_boards";

postgres("an older board writer during an upgrade", () => {
  it("copies late edits before retiring boards and preserves edits made on both sides", async () => {
    const id = randomUUID();
    const schema = `board_${id.replaceAll("-", "")}`;
    const url = new URL(owner!);
    url.searchParams.set("options", `-c search_path=${schema},public`);
    const db = createDb(url.toString());
    const system = asSystem(db.prisma);
    const client = await db.pool.connect();
    try {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(sql("20261009120000_add_boards").split("-- AddForeignKey")[0]!);
      await client.query(sql("20261231230000_ticket_archive"));
      await client.query(sql(track));
      await client.query(`
        CREATE TABLE _prisma_migrations (
          migration_name text, finished_at timestamp, rolled_back_at timestamp, logs text, checksum text
        );
        INSERT INTO _prisma_migrations (migration_name, finished_at) VALUES ('${track}', now());
        CREATE TABLE bots (id text PRIMARY KEY, name text);
        ALTER TABLE tickets ADD FOREIGN KEY ("assigneeBotId") REFERENCES bots(id) ON DELETE SET NULL;
        ALTER TABLE tickets ADD FOREIGN KEY ("createdByBotId") REFERENCES bots(id) ON DELETE SET NULL;
        ALTER TABLE ticket_comments ADD FOREIGN KEY ("authorBotId") REFERENCES bots(id) ON DELETE SET NULL;
        INSERT INTO bots VALUES ('a', 'Analyst'), ('b', 'Reviewer');
        INSERT INTO boards (id, "spaceId", "updatedAt") VALUES ('board', '${id}', now());
        INSERT INTO tickets (id, "boardId", "spaceId", number, title, "updatedAt")
          VALUES ('ticket', 'board', '${id}', 1, 'First', now());
      `);
      await system.organization.create({
        data: { id, name: "Home", slug: id, createdAt: new Date() },
      });
      await system.space.create({ data: { id, organizationId: id, name: "Home" } });
      const held = (previous: string[]) =>
        heldBackMigrations(url.toString(), fileURLToPath(migrations), previous);
      const copy = () => migrateBoardsToCollections(system);
      const records = () =>
        system.collectionRecord.findMany({
          where: { spaceId: id },
          select: { id: true, values: true },
        });
      expect(await held([])).toEqual(expect.arrayContaining([finish, drop]));
      expect(await copy()).toEqual({ boardsMigrated: 1, ticketsMigrated: 1 });
      const [first] = await records();
      expect(first?.values).toMatchObject({ title: "First" });

      await client.query(`
        UPDATE boards SET "ticketPrefix" = 'FIX' WHERE id = 'board';
        UPDATE tickets SET title = 'Edited', "assigneeBotId" = 'a' WHERE id = 'ticket';
        INSERT INTO ticket_comments (id, "ticketId", "spaceId", body, "authorBotId", "updatedAt")
          VALUES ('comment', 'ticket', '${id}', 'Late note', 'b', now());
      `);
      expect(await held([finish, drop])).toEqual(expect.arrayContaining([finish, drop]));
      await expect(client.query(sql(finish))).rejects.toThrow("Ticket changes still need");
      const reason =
        "Ticket changes still need to be copied. Start the updated worker before retrying.";
      const failure = (code: string, message: string) =>
        `Failed.\n\nMigration name: ${finish}\n\nDatabase error code: ${code}\n\nDatabase error:\nERROR: ${message}\n\nDbError {}`;
      const guard = failure("P0001", reason);
      const locks = [failure("40P01", "deadlock"), failure("55P03", "timeout")];
      await client.query(
        `INSERT INTO _prisma_migrations (migration_name, logs, checksum)
          SELECT name, log, encode(sha256(convert_to(contents, 'UTF8')), 'hex')
          FROM (VALUES ($1, $2, $3), ($1, $5, $3), ($1, $6, $3), ($1, $7, $3),
                       ($1, $8, $3), ($1, $9, $3), ($1, $2, 'different'), ($4, $2, $3))
            AS attempts(name, log, contents)`,
        [
          finish,
          guard,
          sql(finish),
          drop,
          ...locks,
          failure("P0001", "Ticket changes still need to be copied. Unrelated error."),
          failure("23505", "Unrelated key: 55P03"),
          failure("P0001", `${reason}\n\nUnrelated second paragraph.`),
        ],
      );
      expect(await held([finish, drop])).toEqual(expect.arrayContaining([finish, drop]));
      const retriable = await client.query(
        "SELECT migration_name, logs FROM _prisma_migrations WHERE rolled_back_at IS NOT NULL ORDER BY logs",
      );
      expect(retriable.rows).toEqual(
        [...locks, guard].map((logs) => ({ migration_name: finish, logs })),
      );
      expect(await copy()).toEqual({ boardsMigrated: 0, ticketsMigrated: 1 });
      expect(await records()).toEqual([
        {
          id: first!.id,
          values: expect.objectContaining({
            ticket_id: "FIX-1",
            title: "Edited",
            assignee: "Analyst",
            comments: expect.stringContaining("Late note"),
          }),
        },
      ]);

      await client.query("DELETE FROM bots WHERE id = 'b'");
      expect(await copy()).toEqual({ boardsMigrated: 0, ticketsMigrated: 0 });
      await client.query("DELETE FROM bots WHERE id = 'a'");
      expect(await copy()).toEqual({ boardsMigrated: 0, ticketsMigrated: 0 });
      expect((await records())[0]?.values).toMatchObject({
        assignee: "Analyst",
        comments: expect.stringContaining("Reviewer"),
      });

      await system.collectionRecord.update({
        where: { id: first!.id },
        data: { values: { title: "Collection edit" }, updatedAt: new Date("2026-01-01T00:00:00Z") },
      });
      await client.query("UPDATE ticket_comments SET body = 'Final note' WHERE id = 'comment'");
      expect(await copy()).toEqual({ boardsMigrated: 0, ticketsMigrated: 1 });
      expect(await copy()).toEqual({ boardsMigrated: 0, ticketsMigrated: 0 });
      const both = await records();
      expect(both).toHaveLength(2);
      expect(both.find((row) => row.id === first!.id)?.values).toEqual({
        title: "Collection edit",
      });
      expect(both.find((row) => row.id !== first!.id)?.values).toMatchObject({
        title: "Edited",
        comments: expect.stringContaining("Final note"),
      });

      expect(await held([drop])).toEqual(expect.arrayContaining([finish, drop]));
      const ready = await held([finish, drop]);
      expect(ready).not.toContain(finish);
      expect(ready).not.toContain(drop);
      await client.query(sql(finish));
      expect((await client.query("SELECT to_regclass('tickets') AS t")).rows).toEqual([
        { t: null },
      ]);
      expect(await copy()).toEqual({ boardsMigrated: 0, ticketsMigrated: 0 });
    } finally {
      try {
        await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        await system.organization.deleteMany({ where: { id } });
      } finally {
        client.release();
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    }
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createPool } from "./database/client.js";

const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && ownerUrl ? describe : describe.skip;

const migration = (name: string) =>
  readFileSync(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");

describePostgres("paid services during the upgrade", () => {
  it("keeps old writers' attribution until the release that retires them", async () => {
    const pool = createPool(ownerUrl!);
    const client = await pool.connect();
    try {
      await client.query(`
        BEGIN;
        CREATE SCHEMA dozo_upgrade;
        SET LOCAL search_path = dozo_upgrade;
        CREATE TABLE model_credit_entries ("callId" text);
        INSERT INTO model_credit_entries VALUES ('service:prior');
      `);
      await client.query(migration("20270321000000_billing_entry_kind"));
      await client.query(migration("20270328000002_dozo_service_kind"));
      await client.query(migration("20270329000000_drop_billing_entry_service_kind"));
      await client.query(`
        INSERT INTO model_credit_entries ("callId") VALUES ('service:old'), ('model:ordinary');
        INSERT INTO model_credit_entries ("callId", kind) VALUES ('service:new', 'paid_service');
      `);
      const retire = migration("20270329000001_dozo_retire_service_kind");
      expect(retire.startsWith("-- deferred\n")).toBe(true);
      await client.query(retire);
      const result = await client.query(`
        SELECT "callId", kind FROM model_credit_entries ORDER BY "callId"
      `);
      expect(result.rows).toEqual([
        { callId: "model:ordinary", kind: "model" },
        { callId: "service:new", kind: "paid_service" },
        { callId: "service:old", kind: "paid_service" },
        { callId: "service:prior", kind: "paid_service" },
      ]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
      await pool.end();
    }
  });
});

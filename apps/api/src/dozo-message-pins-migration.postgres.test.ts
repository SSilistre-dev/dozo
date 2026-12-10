import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, createDb, createPool, createThreadMessage } from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Runs on the branded tree only, against a migrated throwaway database: postgres-tests.sh gives
// every file its own copy, in several time zones. Every migration ran there, so the fork's pin
// table is already dropped: each case makes it again from its own migration and runs the copy as
// a deploy does, as the table owner.

const databaseUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && databaseUrl && ownerUrl ? describe : describe.skip;

const migration = (name: string) =>
  readFileSync(
    new URL(`../../../packages/db/prisma/migrations/${name}/migration.sql`, import.meta.url),
    "utf8",
  );
const CREATE = migration("20270101123000_dozo_message_pins");
const COPY = migration("20270202120000_dozo_message_pins_to_upstream");
const DROP = migration("20270202120100_dozo_message_pins_drop");

/** A pin time with milliseconds, so a shift by any zone's offset or a lost fraction shows. */
const at = (minute: number) => new Date(Date.UTC(2026, 2, 1, 10, minute, 0, 123));

describePostgres("fork pins move to upstream's chat pins (PostgreSQL)", () => {
  const id = `pins-move-${randomUUID()}`;
  const other = `${id}-bo`;
  const spaceId = randomUUID();
  /** A Space with one member: every chat in it is read by that member alone. */
  const soloSpaceId = randomUUID();
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let owner: ReturnType<typeof createPool>;

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    system = asSystem(db.prisma);
    owner = createPool(ownerUrl!);
    const createdAt = new Date();
    for (const user of [id, other])
      await system.user.create({
        data: { id: user, name: user, email: `${user}@example.test`, emailVerified: true },
      });
    await system.organization.create({ data: { id, name: "Team", slug: id, createdAt } });
    await system.space.create({ data: { id: spaceId, organizationId: id, name: "Home" } });
    await system.space.create({ data: { id: soloSpaceId, organizationId: id, name: "Solo" } });
    for (const [user, role] of [
      [id, "owner"],
      [other, "member"],
    ] as const) {
      await system.member.create({
        data: { id: `m-${user}`, organizationId: id, userId: user, role, createdAt },
      });
      await system.spaceMember.create({
        data: { id: randomUUID(), spaceId, organizationId: id, userId: user, role, createdAt },
      });
    }
    await system.spaceMember.create({
      data: {
        id: randomUUID(),
        spaceId: soloSpaceId,
        organizationId: id,
        userId: id,
        role: "owner",
        createdAt,
      },
    });
  });

  beforeEach(async () => {
    await owner.query(`DROP TABLE IF EXISTS "dozo_message_pins"`);
    await owner.query(CREATE);
  });

  afterAll(async () => {
    await system.organization.deleteMany({ where: { id } });
    await system.user.deleteMany({ where: { id: { in: [id, other] } } });
    await db.prisma.$disconnect();
    await db.pool.end();
    await owner.end();
  });

  /**
   * A chat with this many of a new bot's messages, oldest first: by default a member's own chat
   * with a private bot, which only they read; `shared` is the bot's main chat, which the Space
   * shares.
   */
  async function chat(count: number, kind: "own" | "shared" = "own", space = spaceId) {
    const { id: botId } = await system.bot.create({
      data: { spaceId: space, userId: id, name: "Chef", color: "blue" },
    });
    const thread = await system.thread.create({
      data:
        kind === "own"
          ? { spaceId: space, memberBotId: botId, memberUserId: id, userId: id }
          : { spaceId: space, botId, userId: id },
    });
    const messages: string[] = [];
    for (let index = 0; index < count; index++) {
      const message = await createThreadMessage(system, {
        threadId: thread.id,
        role: "bot",
        botId,
        blocks: [{ kind: "text", text: `Reply ${index}` }],
      });
      messages.push(message.id);
    }
    return { threadId: thread.id, messages };
  }

  /** A pin the previous release wrote. */
  const pin = (userId: string, threadId: string, messageId: string, when: Date, space = spaceId) =>
    owner.query(
      `INSERT INTO "dozo_message_pins" ("userId", "spaceId", "threadId", "messageId", "createdAt")
       VALUES ($1, $2, $3, $4, $5::timestamptz)`,
      [userId, space, threadId, messageId, when.toISOString()],
    );

  /** The chat's pins by message, as upstream reads them. */
  async function pinsOf(threadId: string) {
    const rows = await system.message.findMany({
      where: { threadId, pinnedAt: { not: null } },
      select: { id: true, pinnedAt: true },
    });
    return Object.fromEntries(rows.map((row) => [row.id, row.pinnedAt!.toISOString()]));
  }

  const forkPins = async () =>
    Number((await owner.query(`SELECT count(*) AS n FROM "dozo_message_pins"`)).rows[0].n);

  it("pins a message at the earliest time any member pinned it, and empties the fork table", async () => {
    const { threadId, messages } = await chat(2);
    const [first, second] = messages as [string, string];
    await pin(id, threadId, first, at(30));
    await pin(other, threadId, first, at(5));
    await pin(other, threadId, second, at(10));
    await owner.query(COPY);
    expect(await pinsOf(threadId)).toEqual({
      [first]: at(5).toISOString(),
      [second]: at(10).toISOString(),
    });
    expect(await forkPins()).toBe(0);
  });

  it("keeps the time of a message upstream already pinned", async () => {
    const { threadId, messages } = await chat(1);
    const [message] = messages as [string];
    await system.message.update({ where: { id: message }, data: { pinnedAt: at(50) } });
    await pin(id, threadId, message, at(1));
    await owner.query(COPY);
    expect(await pinsOf(threadId)).toEqual({ [message]: at(50).toISOString() });
    expect(await forkPins()).toBe(0);
  });

  it("keeps 20 pins a chat: upstream's first, then the newest fork pins, the later message on a tie", async () => {
    const { threadId, messages } = await chat(21);
    const upstream = messages.slice(0, 5);
    const fork = messages.slice(5);
    for (const message of upstream)
      await system.message.update({ where: { id: message }, data: { pinnedAt: at(0) } });
    // Sixteen fork pins for fifteen free places: the two oldest are pinned at the same time.
    for (const [index, message] of fork.entries())
      await pin(id, threadId, message, at(Math.max(index, 1)));
    await owner.query(COPY);
    const pinned = await pinsOf(threadId);
    expect(Object.keys(pinned).sort()).toEqual(
      [...upstream, ...fork.filter((message) => message !== fork[0])].sort(),
    );
    expect(await forkPins()).toBe(0);
  });

  it("ignores a pin whose message is gone or in another chat", async () => {
    const one = await chat(1);
    const two = await chat(1);
    await pin(id, one.threadId, two.messages[0]!, at(1));
    await pin(id, one.threadId, one.messages[0]!, at(2));
    await system.message.delete({ where: { id: one.messages[0]! } });
    await owner.query(COPY);
    expect(await pinsOf(one.threadId)).toEqual({});
    expect(await pinsOf(two.threadId)).toEqual({});
    expect(await forkPins()).toBe(0);
  });

  it("leaves a pin in a chat others share to go with the table", async () => {
    const shared = await chat(1, "shared");
    await pin(other, shared.threadId, shared.messages[0]!, at(2));
    await owner.query(COPY);
    expect(await pinsOf(shared.threadId)).toEqual({});
    expect(await forkPins()).toBe(1);
    await owner.query(DROP);
    expect(await pinsOf(shared.threadId)).toEqual({});
  });

  it("copies a pin in the bot's chat of a Space with one member", async () => {
    const solo = await chat(1, "shared", soloSpaceId);
    await pin(id, solo.threadId, solo.messages[0]!, at(6), soloSpaceId);
    await owner.query(COPY);
    expect(await pinsOf(solo.threadId)).toEqual({ [solo.messages[0]!]: at(6).toISOString() });
    expect(await forkPins()).toBe(0);
  });

  it("changes nothing when it runs again", async () => {
    const { threadId, messages } = await chat(1);
    await pin(id, threadId, messages[0]!, at(7));
    await owner.query(COPY);
    const once = await pinsOf(threadId);
    await owner.query(COPY);
    expect(await pinsOf(threadId)).toEqual(once);
    expect(once).toEqual({ [messages[0]!]: at(7).toISOString() });
  });

  it("copies a pin the previous release made after the copy, then drops the fork table", async () => {
    expect(DROP.split("\n")[0]).toBe("-- deferred");
    const { threadId, messages } = await chat(2);
    const [early, late] = messages as [string, string];
    await pin(id, threadId, early, at(3));
    await owner.query(COPY);
    await pin(other, threadId, late, at(4));
    await owner.query(DROP);
    expect(await pinsOf(threadId)).toEqual({
      [early]: at(3).toISOString(),
      [late]: at(4).toISOString(),
    });
    const gone = await owner.query(`SELECT to_regclass('dozo_message_pins') IS NULL AS "gone"`);
    expect(gone.rows[0].gone).toBe(true);
  });
});

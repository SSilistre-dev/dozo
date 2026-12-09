import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "./database/client.js";
import { createDb } from "./database/client.js";
import { asSystem, runAsTenant } from "./database/row-security.js";
import { readDozoBotTrust, writeDozoBotTrust } from "./dozo-bot-trust.js";

// Runs on the branded tree only, against a migrated database: DATABASE_URL is the runtime login,
// which row security applies to. The fork's unit gate has no database and skips it.

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

describePostgres("bot trust (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  const users: string[] = [];

  async function user(name: string) {
    const id = `bot-trust-${randomUUID()}`;
    users.push(id);
    await system.user.create({
      data: { id, name, email: `${id}@example.test`, emailVerified: true },
    });
    return id;
  }

  /** A Space with its owner's bot and a second member. */
  async function space() {
    const owner = await user("Ada");
    const other = await user("Eve");
    const createdAt = new Date();
    await system.organization.create({ data: { id: owner, name: "Home", slug: owner, createdAt } });
    const spaceId = randomUUID();
    await system.space.create({
      data: { id: spaceId, organizationId: owner, name: "Home", createdByUserId: owner },
    });
    for (const [userId, role] of [
      [owner, "owner"],
      [other, "member"],
    ] as const) {
      await system.member.create({
        data: { id: `m-${userId}`, organizationId: owner, userId, role, createdAt },
      });
      await system.spaceMember.create({
        data: { id: randomUUID(), spaceId, organizationId: owner, userId, role, createdAt },
      });
    }
    const bot = await system.bot.create({
      data: { spaceId, userId: owner, name: "Chef", color: "slate" },
    });
    return {
      botId: bot.id,
      owner: { userId: owner, spaceId },
      other: { userId: other, spaceId },
    };
  }

  /** The level the member's runs of the bot read, as their own tenant. */
  const read = (member: { userId: string; spaceId: string }, botId: string) =>
    runAsTenant(member, () => readDozoBotTrust(prisma, { botId, userId: member.userId }));

  const write = (
    member: { userId: string; spaceId: string },
    botId: string,
    level: Parameters<typeof writeDozoBotTrust>[2],
  ) => runAsTenant(member, () => writeDozoBotTrust(prisma, { botId, ...member }, level));

  beforeAll(() => {
    const db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
    system = asSystem(prisma);
    close = () => db.pool.end();
  });

  afterAll(async () => {
    await system.organization.deleteMany({ where: { id: { in: users } } });
    await system.user.deleteMany({ where: { id: { in: users } } });
    await close();
  });

  it("trusts the bot for its owner's runs only, and asks for every member's", async () => {
    const { botId, owner, other } = await space();
    expect(await read(owner, botId)).toBe("default");
    await write(owner, botId, "trusted");
    expect(await read(owner, botId)).toBe("trusted");
    expect(await read(other, botId)).toBe("default");
    await write(owner, botId, "always_ask");
    expect(await read(owner, botId)).toBe("always_ask");
    expect(await read(other, botId)).toBe("always_ask");
    await write(owner, botId, "default");
    expect(await system.$queryRaw`SELECT 1 FROM dozo_bot_trust WHERE "botId" = ${botId}`).toEqual(
      [],
    );
  });

  it("stops trusting the bot once someone else owns it", async () => {
    const { botId, owner, other } = await space();
    await write(owner, botId, "trusted");
    await system.bot.update({ where: { id: botId }, data: { userId: other.userId } });
    expect(await read(owner, botId)).toBe("default");
    expect(await read(other, botId)).toBe("default");
  });

  it("keeps always asking after the member who set it leaves the Space", async () => {
    const { botId, owner, other } = await space();
    await write(owner, botId, "always_ask");
    await system.spaceMember.deleteMany({ where: owner });
    expect(await system.bot.count({ where: { id: botId } })).toBe(1);
    expect(await read(other, botId)).toBe("always_ask");
  });
});

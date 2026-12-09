import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "./database/client.js";
import { createDb } from "./database/client.js";
import { asSystem, runAsTenant } from "./database/row-security.js";
import { readDozoGroupLeader, writeDozoGroupLeader } from "./dozo-group-leaders.js";

// Runs against a migrated database only: DATABASE_URL is the runtime login, which row security
// applies to. The fork's unit gate has no database and skips it.

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

describePostgres("a group's leader (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  const ids: string[] = [];

  beforeAll(() => {
    db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
    system = asSystem(db.prisma);
  });
  afterAll(async () => {
    if (!system) return;
    await system.organization.deleteMany({ where: { id: { in: ids } } });
    await system.user.deleteMany({ where: { id: { in: ids } } });
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  /** A Space with a group of two bots. */
  async function group() {
    const id = randomUUID();
    ids.push(id);
    await system.user.create({
      data: { id, name: "Ada", email: `${id}@example.test`, emailVerified: true },
    });
    await system.organization.create({ data: { id, name: "P", slug: id, createdAt: new Date() } });
    await system.space.create({ data: { id, organizationId: id, name: "Home" } });
    const bot = (name: string) =>
      system.bot.create({ data: { spaceId: id, userId: id, name, color: "test" } });
    const [chef, scout] = [await bot("Chef"), await bot("Scout")];
    const created = await system.chatGroup.create({
      data: {
        spaceId: id,
        userId: id,
        name: "Crew",
        members: { create: [{ botId: chef.id }, { botId: scout.id }] },
      },
    });
    const as = <T>(work: () => Promise<T>) => runAsTenant({ spaceId: id, userId: id }, work);
    const lead = (botId: string | null) =>
      as(() =>
        prisma.$transaction((tx) =>
          writeDozoGroupLeader(tx, { groupId: created.id, spaceId: id, botId }),
        ),
      );
    const read = () => as(() => readDozoGroupLeader(prisma, created.id));
    return { groupId: created.id, chef: chef.id, scout: scout.id, lead, read };
  }

  it("sets, replaces and clears a group's leader", async () => {
    const crew = await group();
    expect(await crew.read()).toBeNull();
    await crew.lead(crew.chef);
    expect(await crew.read()).toBe(crew.chef);
    await crew.lead(crew.scout);
    expect(await crew.read()).toBe(crew.scout);
    await crew.lead(null);
    expect(await crew.read()).toBeNull();
  });

  it("ignores a leader that left the group or was archived, and goes with its group", async () => {
    const crew = await group();
    await crew.lead(crew.chef);
    await system.bot.update({ where: { id: crew.chef }, data: { archivedAt: new Date() } });
    expect(await crew.read()).toBeNull();
    await system.bot.update({ where: { id: crew.chef }, data: { archivedAt: null } });
    expect(await crew.read()).toBe(crew.chef);
    await system.chatGroupMember.deleteMany({ where: { groupId: crew.groupId, botId: crew.chef } });
    expect(await crew.read()).toBeNull();
    await system.chatGroup.delete({ where: { id: crew.groupId } });
    const rows = await system.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM dozo_group_leaders WHERE "groupId" = ${crew.groupId}`;
    expect(rows).toEqual([{ n: 0 }]);
  });
});

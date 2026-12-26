import { randomUUID } from "node:crypto";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, createDb, createRepos, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dozoCreateBot } from "./dozo-bot-create.js";

const describeDatabase =
  process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL ? describe : describe.skip;

describeDatabase("creating a bot under an id that is taken", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;

  beforeAll(() => {
    db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
    system = asSystem(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await db.pool.end();
  });

  async function person(): Promise<Actor> {
    const id = `u-${randomUUID()}`;
    const createdAt = new Date();
    await system.user.create({
      data: { id, name: "Person", email: `${id}@example.test`, emailVerified: true },
    });
    await system.organization.create({ data: { id, name: "Personal", slug: id, createdAt } });
    await system.member.create({
      data: { id: `m-${id}`, organizationId: id, userId: id, role: "owner", createdAt },
    });
    await system.space.create({
      data: { id, organizationId: id, name: "Home", createdByUserId: id },
    });
    await system.spaceMember.create({
      data: { id: `sm-${id}`, spaceId: id, organizationId: id, userId: id, role: "owner", createdAt },
    });
    return { userId: id, spaceId: id, email: `${id}@example.test`, isDeploymentOwner: false };
  }

  const create = (actor: Actor, id: string) =>
    runAsTenant(actor, () =>
      dozoCreateBot(createRepos(prisma), actor, {
        id,
        name: "Chef",
        description: "",
        instructions: "",
        notifyOnFinish: false,
      }),
    );

  it("answers the owner's retry with the bot and everyone else with a bare conflict", async () => {
    const owner = await person();
    const stranger = await person();
    const id = randomUUID();
    await create(owner, id);

    await expect(create(owner, id)).resolves.toMatchObject({ id });
    const refusal = { kind: "CONFLICT", message: "This id is already taken." };
    await expect(create(stranger, id)).rejects.toMatchObject(refusal);
    // The owner's own archived bot keeps its id, and is refused in the same words.
    await system.bot.update({ where: { id }, data: { archivedAt: new Date() } });
    await expect(create(owner, id)).rejects.toMatchObject(refusal);
  });
});

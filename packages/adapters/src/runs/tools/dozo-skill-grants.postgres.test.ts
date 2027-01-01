import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, commitBotUpdate, createDb, createThreadEvents, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryRealtimeFanout } from "../../notifications/realtime.js";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall } from "./run-tool-gate.js";
import { taskTools } from "./run-tools-tasks.js";

const postgres = describe.runIf(process.env.VERIFY_DATABASE === "1");

postgres("grants for skills created in a shared bot's chat", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const creator = randomUUID();
  const owner = randomUUID();
  const editor = randomUUID();
  const users = [creator, owner, editor];

  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL!);
    system = asSystem(db.prisma);
    const createdAt = new Date();
    await system.organization.create({
      data: { id: organizationId, name: "Shared", slug: organizationId, createdAt },
    });
    await system.space.create({ data: { id: spaceId, organizationId, name: "Work" } });
    for (const userId of users) {
      const role = userId === owner ? "owner" : "member";
      await system.user.create({
        data: { id: userId, name: "Member", email: `${userId}@example.test` },
      });
      await system.member.create({
        data: { id: randomUUID(), organizationId, userId, role, createdAt },
      });
      await system.spaceMember.create({
        data: { id: randomUUID(), spaceId, organizationId, userId, role, createdAt },
      });
    }
  });

  afterAll(async () => {
    await system.organization.deleteMany({ where: { id: organizationId } });
    await system.user.deleteMany({ where: { id: { in: users } } });
    await db.pool.end();
  });

  async function bot(access: string, allowedSkillIds: string[] = []) {
    return system.bot.create({
      data: {
        spaceId,
        userId: creator,
        name: "Assistant",
        color: "ink",
        allSkills: false,
        allowedSkillIds,
        access,
        spaceRole: "editor",
        thread: { create: { spaceId, userId: creator } },
      },
      include: { thread: true },
    });
  }

  const saved = async (id: string) =>
    (await system.bot.findUniqueOrThrow({ where: { id } })).allowedSkillIds;

  async function createSkill(initial: Awaited<ReturnType<typeof bot>>, userId: string) {
    const { prisma } = db;
    const run = { spaceId, userId };
    const ctx = {
      deps: { prisma, events: createThreadEvents(prisma, new InMemoryRealtimeFanout()) },
      run,
      bot: { ...initial },
      thread: initial.thread,
    } as unknown as RunContext;
    const result = await runAsTenant(
      run,
      () =>
        taskTools.skill_manage!(ctx, {
          args: {
            action: "create",
            name: `Triage-${randomUUID().slice(0, 12)}`,
            description: "Sort issues",
          },
          finish: async (value: unknown) => value,
        } as unknown as ToolCall) as Promise<{ id: string; ok: boolean }>,
    );
    expect(result.ok).toBe(true);
    const created = await system.agentSkill.findUniqueOrThrow({ where: { id: result.id } });
    expect(created.userId).toBe(userId);
    return { id: result.id, allowed: ctx.bot.allowedSkillIds.includes(result.id) };
  }

  it.each(["space", "selected"])("leaves a %s editor's skill personal", async (access) => {
    const shared = await bot(access, ["existing"]);
    if (access === "selected") {
      await system.botMember.create({
        data: { spaceId, userId: editor, botId: shared.id, role: "editor" },
      });
    }
    expect((await createSkill(shared, editor)).allowed).toBe(false);
    expect(await saved(shared.id)).toEqual(["existing"]);
  });

  it("rejects a silent append without an actor or after a switch to all skills", async () => {
    const shared = await bot("space");
    const append = (actor?: { spaceId: string; userId: string }) =>
      commitBotUpdate({
        prisma: system,
        notify: async () => undefined,
        actor,
        spaceId,
        botId: shared.id,
        threadId: shared.thread!.id,
        emitBotUpdated: false,
        data: { allowedSkillIds: { push: "pending" } },
      });
    expect(await append()).toBeNull();
    await system.bot.update({ where: { id: shared.id }, data: { allSkills: true } });
    expect(await append({ spaceId, userId: creator })).toBeNull();
    expect(await saved(shared.id)).toEqual([]);
  });

  it("lets the Space owner grant a skill on someone else's bot", async () => {
    const shared = await bot("space");
    const skill = await createSkill(shared, owner);
    expect(skill.allowed).toBe(true);
    expect(await saved(shared.id)).toEqual([skill.id]);
  });

  it("gives just one concurrent grant the last slot in the saved and running selections", async () => {
    const original = Array.from({ length: 199 }, (_, i) => `skill-${i}`);
    const shared = await bot("space", original);
    const results = await Promise.all([createSkill(shared, creator), createSkill(shared, creator)]);
    const granted = results.filter((skill) => skill.allowed);
    expect(granted).toHaveLength(1);
    expect(await saved(shared.id)).toEqual([...original, granted[0]!.id]);
  });
});

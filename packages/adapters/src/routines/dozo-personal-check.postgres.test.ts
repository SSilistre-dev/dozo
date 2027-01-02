import { randomUUID } from "node:crypto";
import type { Actor, UpdateBotInput } from "@rakazo/contracts";
import { FIRST_BOT_SPAWN_KEY } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  commitBotUpdate,
  createDb,
  createOrganizationWithDefaultSpace,
  createRepos,
  createThreadMessage,
  isPersonalCheckIn,
  personalOrganizationSlug,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryJobQueue } from "../runs/wakeups/in-memory-job-queue.js";
import { dozoPersonalCheckAllowed, dozoPersonalCheckCurrent } from "./dozo-personal-check.js";
import { reconcilePersonalCheckIns } from "./strategic-initiative.js";

const url = process.env.DATABASE_URL;
// The database gate supplies a migrated database. Unit runs have none.
const describePostgres = describe.runIf(Boolean(process.env.VERIFY_DATABASE && url));
type Change = Pick<UpdateBotInput, "conversationMode" | "isPrimary" | "proactiveEnabled">;

describePostgres("personal check-ins on a bot that changes mode (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const jobs = new InMemoryJobQueue();
  const spaces: string[] = [];
  const users: string[] = [];

  beforeAll(() => {
    db = createDb(url!);
    system = asSystem(db.prisma);
  });

  afterAll(async () => {
    await jobs.close();
    if (!db) return;
    await system.organization.deleteMany({ where: { id: { in: spaces } } });
    await system.user.deleteMany({ where: { id: { in: users } } });
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  async function person(spaceId: string): Promise<Actor> {
    const userId = randomUUID();
    const email = `${userId}@example.test`;
    users.push(userId);
    await system.user.create({ data: { id: userId, name: "Example", email, emailVerified: true } });
    return { spaceId, userId, email, isDeploymentOwner: false };
  }

  async function setup() {
    const { prisma } = db;
    const spaceId = randomUUID();
    const owner = await person(spaceId);
    spaces.push(spaceId);
    await createOrganizationWithDefaultSpace(system, {
      userId: owner.userId,
      orgId: spaceId,
      name: "Home",
      slug: personalOrganizationSlug(owner.userId),
    });
    const repos = createRepos(prisma);
    const bot = await runAsTenant(owner, () =>
      repos.createBot(owner, {
        name: "Helper",
        description: "",
        instructions: "",
        notifyOnFinish: false,
        conversationMode: "shared",
        spawnKey: FIRST_BOT_SPAWN_KEY,
      }),
    );
    const join = async () => {
      const member = await person(spaceId);
      const data = {
        organizationId: spaceId,
        userId: member.userId,
        role: "member",
        createdAt: new Date(),
      };
      await system.member.create({ data: { ...data, id: randomUUID() } });
      return member;
    };
    const view = (actor = owner) => runAsTenant(actor, () => repos.getBotView(actor, bot.id));
    const save = ({ conversationMode, ...settings }: Change, actor = owner) =>
      runAsTenant(actor, async () => {
        const { thread } = await repos.getBot(actor, bot.id);
        return commitBotUpdate({
          actor,
          prisma,
          spaceId,
          botId: bot.id,
          threadId: thread!.id,
          notify: async () => undefined,
          emitBotUpdated: true,
          data: conversationMode ? { conversationMode } : {},
          ...settings,
        });
      });
    const post = (threadId: string, text: string) =>
      runAsTenant(owner, () =>
        createThreadMessage(prisma, {
          threadId,
          role: "user",
          authorUserId: owner.userId,
          blocks: [{ kind: "text", text }],
        }),
      );
    // Scope the sweep to this fixture. Two days of silence qualify without a connected app.
    const sweep = (since: Date) =>
      runAsTenant(owner, () =>
        reconcilePersonalCheckIns({
          prisma,
          jobs,
          now: new Date(since.getTime() + 2 * 86_400_000),
          pageSize: 10,
        }),
      );
    // Both member chats are visible to the worker. Keep the original bot snapshot across saves.
    const current = (threadId: string, userId = owner.userId) =>
      dozoPersonalCheckCurrent(system, bot, threadId, userId);
    return { owner, bot, join, view, save, post, sweep, current };
  }

  it("keeps consent and private history out of the shared chat after both switches", async () => {
    const { owner, bot, join, view, save, post, sweep, current } = await setup();
    const shared = await post(bot.threadId, "Shared plan");
    // An older writer could opt in a shared bot while its owner was alone.
    const legacyOptIn = () =>
      system.bot.update({
        where: { id: bot.id },
        data: { primaryForUserId: owner.userId, proactiveEnabled: true },
      });
    const flags = () =>
      system.bot.findUniqueOrThrow({
        where: { id: bot.id },
        select: { primaryForUserId: true, proactiveEnabled: true },
      });
    await legacyOptIn();
    expect(await view()).toMatchObject({
      canBePrimary: false,
      isPrimary: false,
      proactiveEnabled: false,
      dozoShowConversationMode: true,
    });
    await expect(save({ isPrimary: true })).rejects.toMatchObject({ kind: "CONFLICT" });
    await expect(save({ proactiveEnabled: true })).rejects.toMatchObject({ kind: "CONFLICT" });
    await sweep(shared.createdAt);
    expect(await system.run.count({ where: { botId: bot.id } })).toBe(0);

    await save({ conversationMode: "private" });
    expect(await flags()).toEqual({ primaryForUserId: null, proactiveEnabled: false });
    const mine = await view();
    expect(mine.threadId).not.toBe(bot.threadId);
    const note = await post(mine.threadId, "Owner only");
    expect(await current(mine.threadId)).toBe(false);
    await save({ isPrimary: true });
    expect(await current(mine.threadId)).toBe(false);
    await save({ proactiveEnabled: true });
    expect(await current(mine.threadId)).toBe(true);

    const member = await join();
    const theirs = await view(member);
    expect(theirs.threadId).not.toBe(mine.threadId);
    expect(theirs).toMatchObject({ canBePrimary: false, isPrimary: false, preview: "" });
    expect(await view()).toMatchObject({
      isPrimary: true,
      proactiveEnabled: true,
      spaceShared: true,
      preview: "Owner only",
    });
    await expect(save({ proactiveEnabled: false }, member)).rejects.toMatchObject({
      kind: "FORBIDDEN",
    });
    expect(await current(mine.threadId)).toBe(true);
    expect(await current(mine.threadId, member.userId)).toBe(false);
    expect(await current(theirs.threadId)).toBe(false);
    expect(await current(theirs.threadId, member.userId)).toBe(false);
    expect(await current(bot.threadId)).toBe(false);

    // A stale primary link cannot grant another member access or keep the owner's check alive.
    await system.bot.update({ where: { id: bot.id }, data: { primaryForUserId: member.userId } });
    expect(await current(theirs.threadId, member.userId)).toBe(false);
    expect(await current(mine.threadId)).toBe(false);
    await legacyOptIn();

    await save({ conversationMode: "shared" });
    expect(await flags()).toEqual({ primaryForUserId: null, proactiveEnabled: false });
    expect(await current(mine.threadId)).toBe(false);
    expect(await view(member)).toMatchObject({ threadId: bot.threadId, preview: "Shared plan" });
    const visible = await runAsTenant(member, () =>
      db.prisma.message.findMany({
        where: { id: { in: [shared.id, note.id] } },
        select: { id: true },
      }),
    );
    expect(visible).toEqual([{ id: shared.id }]);

    // A retained member thread and stale flags must not authorize a retry in shared mode.
    await legacyOptIn();
    expect(await current(mine.threadId)).toBe(false);
  });

  it("rechecks consent while a personal check waits in the owner's chat", async () => {
    const { owner, bot, join, view, save, post, sweep } = await setup();
    const shared = await post(bot.threadId, "Earlier shared question");
    await save({ conversationMode: "private" });
    await save({ isPrimary: true });
    await save({ proactiveEnabled: true });
    const { threadId } = await view();
    await join();
    await sweep(shared.createdAt);
    expect(await system.run.count({ where: { botId: bot.id } })).toBe(0);

    const entry = await post(threadId, "Private question");
    await sweep(entry.createdAt);
    const queued = await system.run.findMany({
      where: { botId: bot.id },
      include: { bot: true, thread: true },
    });
    expect(queued).toMatchObject([{ threadId, userId: owner.userId, status: "queued" }]);
    const run = queued[0]!;
    expect(isPersonalCheckIn(run)).toBe(true);
    expect(dozoPersonalCheckAllowed(run.bot, run.thread, run.userId)).toBe(true);
    const canContinue = () =>
      runAsTenant(owner, () =>
        dozoPersonalCheckCurrent(db.prisma, run.bot, run.threadId, run.userId),
      );
    expect(await canContinue()).toBe(true);
    await save({ proactiveEnabled: false });
    expect(await canContinue()).toBe(false);
    expect(await view()).toMatchObject({ isPrimary: true, proactiveEnabled: false });
  });
});

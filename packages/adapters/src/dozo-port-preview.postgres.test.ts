import { randomUUID } from "node:crypto";
import type { Actor } from "@rakazo/contracts";
import type { PortPreviewGrant } from "@rakazo/core/node/dozo-port-preview";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, createDb, createRepos, runAsSystem, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  enterPortPreview,
  listPortPreviews,
  openPortPreview,
  openPortPreviewLabel,
  portPreviewForGrant,
  resolvePortPreview,
} from "./dozo-port-preview.js";

// Runs against a migrated database only (dozo/docker/postgres-tests.sh), in three database time
// zones. The fork's unit gate has no database and skips it.
const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

describePostgres("port previews (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const organizations: string[] = [];

  beforeAll(() => {
    db = createDb(process.env.DATABASE_URL!);
    system = asSystem(db.prisma);
  });

  afterAll(async () => {
    if (organizations.length) {
      await system.organization.deleteMany({ where: { id: { in: organizations } } });
      await system.user.deleteMany({ where: { id: { in: organizations } } });
    }
    await db?.pool.end();
  });

  async function person(organizationId?: string) {
    const id = `port-preview-${randomUUID()}`;
    organizations.push(id);
    await system.user.create({
      data: { id, name: "Ada", email: `${id}@example.test`, emailVerified: true },
    });
    const org = organizationId ?? id;
    if (!organizationId)
      await system.organization.create({
        data: { id, name: "Personal", slug: id, createdAt: new Date() },
      });
    await system.member.create({
      data: {
        id: `m-${id}`,
        organizationId: org,
        userId: id,
        role: organizationId ? "member" : "owner",
        createdAt: new Date(),
      },
    });
    return { id, organizationId: org };
  }

  async function join(spaceId: string, who: { id: string; organizationId: string }) {
    await system.spaceMember.create({
      data: {
        id: randomUUID(),
        spaceId,
        organizationId: who.organizationId,
        userId: who.id,
        role: "member",
        createdAt: new Date(),
      },
    });
  }

  /** A Space with its owner, a second member, a bot and the bot's running computer. */
  async function setup() {
    const owner = await person();
    const spaceId = randomUUID();
    await system.space.create({
      data: {
        id: spaceId,
        organizationId: owner.organizationId,
        name: "Home",
        createdByUserId: owner.id,
      },
    });
    await join(spaceId, owner);
    const member = await person(owner.organizationId);
    await join(spaceId, member);
    const actor: Actor = {
      userId: owner.id,
      spaceId,
      email: `${owner.id}@example.test`,
      isDeploymentOwner: false,
    };
    const bot = await runAsTenant(actor, () =>
      createRepos(db.prisma).createBot(actor, {
        name: "Scout",
        description: "",
        instructions: "",
        notifyOnFinish: false,
      }),
    );
    const computer = await system.computer.create({
      data: {
        spaceId,
        userId: owner.id,
        scope: "dedicated",
        scopeKey: `bot:${bot.id}`,
        homeKey: bot.id,
        kind: "docker",
        providerRef: `container-${bot.id}`,
        state: "running",
        runningSince: new Date(),
      },
    });
    // Moving the bot to a computer bumps its screen generation, as every grant then must name.
    const { screenGeneration } = await system.bot.update({
      where: { id: bot.id },
      data: { computerId: computer.id },
    });
    return {
      owner,
      member,
      actor,
      spaceId,
      botId: bot.id,
      computerId: computer.id,
      botGeneration: screenGeneration,
    };
  }

  function grantFor(
    s: Awaited<ReturnType<typeof setup>>,
    label: string,
    overrides: Partial<PortPreviewGrant> = {},
  ): PortPreviewGrant {
    return {
      userId: s.member.id,
      spaceId: s.spaceId,
      botId: s.botId,
      label,
      port: 3000,
      computerId: s.computerId,
      botGeneration: s.botGeneration,
      computerGeneration: 0,
      bindHash: "b".repeat(64),
      path: "/",
      nonce: randomUUID(),
      expiresAt: Date.now() + 60_000,
      ...overrides,
    };
  }

  const open = (s: Awaited<ReturnType<typeof setup>>, port = 3000) =>
    runAsTenant(s.actor, () =>
      openPortPreview(db.prisma, {
        spaceId: s.spaceId,
        botId: s.botId,
        computerId: s.computerId,
        port,
      }),
    );
  const enter = (grant: PortPreviewGrant, hash: string) =>
    runAsSystem("test", () => enterPortPreview(db.prisma, grant, hash));
  const target = vi.fn(async () => ({ state: "open" as const, hostname: "10.214.0.2" }));
  const resolve = (label: string, hash: string) =>
    runAsSystem("test", () => resolvePortPreview(db.prisma, label, hash, () => target));

  it("keeps one label per port on a boot, at most five ports, and a new label after a restart", async () => {
    const s = await setup();
    const first = await open(s);
    expect(first).toMatchObject({ label: expect.stringMatching(/^[a-z2-7]{26}$/) });
    expect(await open(s)).toEqual(first);
    for (const port of [3001, 3002, 3003, 3004]) await open(s, port);
    expect(await open(s, 3005)).toBe("limit");
    const listed = await runAsTenant(s.actor, () =>
      listPortPreviews(db.prisma, { spaceId: s.spaceId, botId: s.botId }),
    );
    expect(listed).toEqual([3000, 3001, 3002, 3003, 3004]);
    await system.computer.update({
      where: { id: s.computerId },
      data: { runningSince: new Date(Date.now() + 1_000) },
    });
    expect(
      await runAsTenant(s.actor, () =>
        listPortPreviews(db.prisma, { spaceId: s.spaceId, botId: s.botId }),
      ),
    ).toEqual([]);
    const reopened = await open(s);
    expect(reopened).not.toEqual(first);
    expect(
      await runAsTenant(s.actor, () =>
        listPortPreviews(db.prisma, { spaceId: s.spaceId, botId: s.botId }),
      ),
    ).toEqual([3000]);
  });

  it("keeps nothing for a computer that is not running", async () => {
    const s = await setup();
    await system.computer.update({ where: { id: s.computerId }, data: { state: "stopped" } });
    expect(await open(s)).toBe("not_running");
  });

  it("shows a Space's previews to that Space only", async () => {
    const s = await setup();
    const other = await setup();
    await open(s);
    const leaked = await runAsTenant(other.actor, () =>
      openPortPreviewLabel(db.prisma, {
        spaceId: s.spaceId,
        botId: s.botId,
        computerId: s.computerId,
        port: 3000,
      }),
    );
    expect(leaked).toBeNull();
    expect(
      await runAsTenant(other.actor, () =>
        listPortPreviews(db.prisma, { spaceId: s.spaceId, botId: s.botId }),
      ),
    ).toEqual([]);
  });

  it("lets a member in once per grant, and nobody outside the Space", async () => {
    const s = await setup();
    const { label } = (await open(s)) as { label: string };
    const grant = grantFor(s, label);
    expect(await enter(grant, randomUUID())).toBe("created");
    expect(await enter(grant, randomUUID())).toBe("used");
    const outsider = await person();
    expect(await enter(grantFor(s, label, { userId: outsider.id }), randomUUID())).toBe("refused");
    const other = await setup();
    expect(await enter(grantFor(s, label, { spaceId: other.spaceId }), randomUUID())).toBe(
      "refused",
    );
    expect(await enter(grantFor(s, label, { port: 3001 }), randomUUID())).toBe("refused");
    expect(await enter(grantFor(s, label, { computerGeneration: 1 }), randomUUID())).toBe(
      "refused",
    );
  });

  it("names a grant only for an open preview on the current boot", async () => {
    const s = await setup();
    const { label } = (await open(s)) as { label: string };
    const found = await runAsSystem("test", () => portPreviewForGrant(db.prisma, label));
    expect(found).toMatchObject({
      spaceId: s.spaceId,
      botId: s.botId,
      port: 3000,
      botGeneration: s.botGeneration,
    });
    await system.computer.update({
      where: { id: s.computerId },
      data: { runningSince: new Date(Date.now() + 1_000) },
    });
    expect(await runAsSystem("test", () => portPreviewForGrant(db.prisma, label))).toBeNull();
  });

  it("lets exactly one of two redemptions of the same grant at once through", async () => {
    const s = await setup();
    const { label } = (await open(s)) as { label: string };
    const grant = grantFor(s, label);
    const results = await Promise.all([enter(grant, randomUUID()), enter(grant, randomUUID())]);
    expect(results.sort()).toEqual(["created", "used"]);
  });

  it("uses no grant on a sleeping computer", async () => {
    const s = await setup();
    const { label } = (await open(s)) as { label: string };
    await system.computer.update({ where: { id: s.computerId }, data: { state: "stopped" } });
    const grant = grantFor(s, label);
    expect(await enter(grant, randomUUID())).toBe("asleep");
    // Stopping and starting moves the computer's screen generation on: the old grant is spent.
    const woken = await system.computer.update({
      where: { id: s.computerId },
      data: { state: "running", runningSince: new Date(Date.now() + 1_000) },
    });
    expect(await enter(grant, randomUUID())).toBe("refused");
    const { label: next } = (await open(s)) as { label: string };
    expect(
      await enter(grantFor(s, next, { computerGeneration: woken.screenGeneration }), randomUUID()),
    ).toBe("created");
  });

  it("asks again on every request, and stops the session when anything it stood on changes", async () => {
    const s = await setup();
    const { label } = (await open(s)) as { label: string };
    const session = async () => {
      const hash = randomUUID();
      expect(await enter(grantFor(s, label), hash)).toBe("created");
      return hash;
    };
    const hash = await session();
    expect(await resolve(label, hash)).toMatchObject({
      state: "open",
      target: { hostname: "10.214.0.2", port: 3000, container: `container-${s.botId}` },
    });
    expect(await resolve("bcdefghijklmnopqrstuvwxyza", hash)).toEqual({ state: "refused" });

    target.mockClear();
    await system.computer.update({ where: { id: s.computerId }, data: { state: "suspending" } });
    expect(await resolve(label, hash)).toEqual({ state: "asleep" });
    expect(target).not.toHaveBeenCalled();
    await system.computer.update({ where: { id: s.computerId }, data: { state: "running" } });

    await system.$executeRaw`UPDATE dozo_port_preview_sessions SET "expiresAt" = CURRENT_TIMESTAMP - interval '1 second' WHERE "tokenHash" = ${hash}`;
    expect(await resolve(label, hash)).toEqual({ state: "refused" });

    const generation = await session();
    await system.computer.update({
      where: { id: s.computerId },
      data: { screenGeneration: { increment: 1 } },
    });
    expect(await resolve(label, generation)).toEqual({ state: "refused" });
  });

  it("ends the session when the member leaves, the bot is archived or the computer restarts", async () => {
    const left = await setup();
    const leftLabel = ((await open(left)) as { label: string }).label;
    const leftHash = randomUUID();
    expect(await enter(grantFor(left, leftLabel), leftHash)).toBe("created");
    expect(await resolve(leftLabel, leftHash)).toMatchObject({ state: "open" });
    await system.spaceMember.deleteMany({
      where: { spaceId: left.spaceId, userId: left.member.id },
    });
    expect(await resolve(leftLabel, leftHash)).toEqual({ state: "refused" });

    const archived = await setup();
    const archivedLabel = ((await open(archived)) as { label: string }).label;
    const archivedHash = randomUUID();
    expect(await enter(grantFor(archived, archivedLabel), archivedHash)).toBe("created");
    expect(await resolve(archivedLabel, archivedHash)).toMatchObject({ state: "open" });
    await system.bot.update({ where: { id: archived.botId }, data: { archivedAt: new Date() } });
    expect(await resolve(archivedLabel, archivedHash)).toEqual({ state: "refused" });

    const restarted = await setup();
    const restartedLabel = ((await open(restarted)) as { label: string }).label;
    const restartedHash = randomUUID();
    expect(await enter(grantFor(restarted, restartedLabel), restartedHash)).toBe("created");
    expect(await resolve(restartedLabel, restartedHash)).toMatchObject({ state: "open" });
    await system.computer.update({
      where: { id: restarted.computerId },
      data: { runningSince: new Date(Date.now() + 5_000) },
    });
    expect(await resolve(restartedLabel, restartedHash)).toEqual({ state: "refused" });
  });
});

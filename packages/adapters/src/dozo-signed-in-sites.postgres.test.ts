import { randomUUID } from "node:crypto";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, createDb, createRepos, runAsTenant } from "@rakazo/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SignInPlace } from "./dozo-signed-in-sites.js";
import {
  allowSignedIn,
  forgetSignIns,
  heldSites,
  recordedSignIns,
  recordSignIns,
} from "./dozo-signed-in-sites.js";

// Runs against a migrated database only (dozo/docker/postgres-tests.sh). The fork's unit gate has no
// database and skips it.
const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

describePostgres("the sites a bot's browser is signed in to (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const users: string[] = [];
  const spaces: string[] = [];

  beforeAll(() => {
    db = createDb(process.env.DATABASE_URL!);
    system = asSystem(db.prisma);
  });
  beforeEach(() => vi.stubEnv("DOZO_SITE_SIGN_INS", "on"));
  afterEach(() => vi.unstubAllEnvs());

  afterAll(async () => {
    if (spaces.length) await system.organization.deleteMany({ where: { id: { in: spaces } } });
    if (users.length) await system.user.deleteMany({ where: { id: { in: users } } });
    await db?.pool.end();
  });

  async function person() {
    const id = `sign-ins-${randomUUID()}`;
    users.push(id);
    await system.user.create({
      data: { id, name: "Ada", email: `${id}@example.test`, emailVerified: true },
    });
    return id;
  }

  /** A person with a Space, two bots on a computer each, and two chats with the first. */
  async function home() {
    const userId = await person();
    const createdAt = new Date();
    spaces.push(userId);
    await system.organization.create({
      data: { id: userId, name: "Personal", slug: userId, createdAt },
    });
    await system.member.create({
      data: { id: `m-${userId}`, organizationId: userId, userId, role: "owner", createdAt },
    });
    const spaceId = randomUUID();
    await system.space.create({
      data: { id: spaceId, organizationId: userId, name: "Home", createdByUserId: userId },
    });
    await system.spaceMember.create({
      data: {
        id: randomUUID(),
        spaceId,
        organizationId: userId,
        userId,
        role: "owner",
        createdAt,
      },
    });
    const actor: Actor = {
      userId,
      spaceId,
      email: `${userId}@example.test`,
      isDeploymentOwner: false,
    };
    const bot = (name: string) =>
      runAsTenant(actor, () =>
        createRepos(db.prisma).createBot(actor, {
          name,
          description: "",
          instructions: "",
          notifyOnFinish: false,
        }),
      );
    const [scout, other] = [await bot("Scout"), await bot("Other")];
    const computer = async () => {
      const key = `sign-ins-${randomUUID()}`;
      const data = { spaceId, userId, scopeKey: key, homeKey: key, kind: "docker" };
      return (await system.computer.create({ data })).id;
    };
    const chat = await system.thread.create({ data: { spaceId, userId, helperBotId: scout.id } });
    return {
      userId,
      place: { computerId: await computer(), botId: scout.id } as SignInPlace,
      otherComputer: await computer(),
      otherBot: other.id,
      main: scout.threadId,
      second: chat.id,
    };
  }

  const asker = (userId: string, threadId: string, runId = "") => ({ userId, threadId, runId });

  it("keeps each site once by name, for one bot on one computer", async () => {
    const { userId, place, otherComputer, otherBot, main } = await home();
    await recordSignIns(db.prisma, place, userId, ["shop.test", "example.test", "shop.test"]);
    await recordSignIns(db.prisma, place, userId, ["example.test"]);
    const held = (at: SignInPlace) => heldSites(db.prisma, at, asker(userId, main));
    expect(await held(place)).toEqual([
      { site: "example.test", mine: true, page: false, command: false },
      { site: "shop.test", mine: true, page: false, command: false },
    ]);
    expect((await recordedSignIns(db.prisma, place)).sort()).toEqual(["example.test", "shop.test"]);
    expect(await held({ ...place, botId: otherBot })).toEqual([]);
    expect(await held({ ...place, computerId: otherComputer })).toEqual([]);
  });

  it("holds an answer for its person, bot, chat, kind and run only", async () => {
    const { userId, place, otherBot, main, second } = await home();
    const ben = await person();
    for (const botId of [place.botId, otherBot])
      await recordSignIns(db.prisma, { ...place, botId }, userId, ["example.test", "shop.test"]);
    await recordSignIns(db.prisma, place, ben, ["example.test"]);
    await allowSignedIn(db.prisma, place.botId, asker(userId, main), "page", ["example.test"]);
    await allowSignedIn(db.prisma, place.botId, asker(userId, main), "page", ["example.test"]);
    await allowSignedIn(db.prisma, place.botId, asker(userId, second, "run-1"), "command", [
      "example.test",
      "shop.test",
    ]);
    const allowed = async (who: ReturnType<typeof asker>, botId = place.botId) =>
      (await heldSites(db.prisma, { ...place, botId }, who)).flatMap(({ site, page, command }) => [
        ...(page ? [`page ${site}`] : []),
        ...(command ? [`command ${site}`] : []),
      ]);
    expect(await allowed(asker(userId, main))).toEqual(["page example.test"]);
    expect(await allowed(asker(userId, second))).toEqual([]);
    expect(await allowed(asker(userId, main), otherBot)).toEqual([]);
    expect(await allowed(asker(ben, main))).toEqual([]);
    // An answer to one run from outside is not an answer to the next, and the chat's is not its.
    expect(await allowed(asker(userId, main, "run-1"))).toEqual([]);
    expect(await allowed(asker(userId, second, "run-2"))).toEqual([]);
    expect(await allowed(asker(userId, second, "run-1"))).toEqual([
      "command example.test",
      "command shop.test",
    ]);
  });

  it("gives nobody else the use of a site, also once its person is gone", async () => {
    const { userId, place, main } = await home();
    const ben = await person();
    await recordSignIns(db.prisma, place, ben, ["example.test"]);
    // Even an answer of their own opens nothing for someone who did not sign in there.
    await allowSignedIn(db.prisma, place.botId, asker(userId, main), "page", ["example.test"]);
    const closed = [{ site: "example.test", mine: false, page: false, command: false }];
    expect(await heldSites(db.prisma, place, asker(userId, main))).toEqual(closed);
    await system.user.delete({ where: { id: ben } });
    expect(await heldSites(db.prisma, place, asker(userId, main))).toEqual(closed);
  });

  it("asks again after a sign-out, and forgets everything with the computer, bot or chat", async () => {
    const { userId, place, otherComputer, otherBot, main } = await home();
    const sites = ["example.test", "shop.test"];
    await recordSignIns(db.prisma, place, userId, sites);
    await recordSignIns(db.prisma, { ...place, computerId: otherComputer }, userId, sites);
    await recordSignIns(db.prisma, { ...place, botId: otherBot }, userId, sites);
    await allowSignedIn(db.prisma, place.botId, asker(userId, main), "page", sites);
    await forgetSignIns(db.prisma, place, ["example.test"]);
    expect(await recordedSignIns(db.prisma, place)).toEqual(["shop.test"]);
    await recordSignIns(db.prisma, place, userId, ["example.test"]);
    const pages = async () =>
      (await heldSites(db.prisma, place, asker(userId, main))).map(({ page }) => page);
    expect(await pages()).toEqual([false, true]);
    expect(await recordedSignIns(db.prisma, { ...place, botId: otherBot })).toHaveLength(2);

    await system.computer.delete({ where: { id: otherComputer } });
    expect(await recordedSignIns(db.prisma, { ...place, computerId: otherComputer })).toEqual([]);
    expect(await recordedSignIns(db.prisma, place)).toHaveLength(2);
    await system.bot.delete({ where: { id: otherBot } });
    expect(await recordedSignIns(db.prisma, { ...place, botId: otherBot })).toEqual([]);
  });

  it("stores nothing while the server has not turned it on", async () => {
    const { userId, place } = await home();
    vi.stubEnv("DOZO_SITE_SIGN_INS", "off");
    await recordSignIns(db.prisma, place, userId, ["example.test"]);
    vi.stubEnv("DOZO_SITE_SIGN_INS", "on");
    expect(await recordedSignIns(db.prisma, place)).toEqual([]);
  });
});

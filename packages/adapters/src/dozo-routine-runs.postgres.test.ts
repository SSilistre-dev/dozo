import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createThreadMessage,
  provisionMessagingIdentity,
  routineVisibleWhere,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RoutineScope } from "./dozo-routine-runs.js";
import { dozoWithLastRuns, listRoutineRunsForBot } from "./dozo-routine-runs.js";

// Runs on the branded tree only, against a migrated database (dozo/docker/postgres-tests.sh, in
// UTC and two other database time zones). The fork's unit gate has no database and skips it.
const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && url ? describe : describe.skip;

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 9, minute));

describePostgres("a routine's runs as a bot reads them (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let owner: { userId: string; spaceId: string; botId: string; threadId: string };
  const address = `dozo-routine-runs-${randomUUID()}@example.test`;

  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    owner = await runAsSystem("routine runs fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
  });

  afterAll(async () => {
    if (owner) {
      await system.messagingIdentity.deleteMany({ where: { address } });
      await system.organization.deleteMany({ where: { id: owner.spaceId } });
      await system.user.deleteMany({ where: { id: owner.userId } });
    }
    if (db) {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  const scope = (fields: Partial<RoutineScope> = {}): RoutineScope => ({
    spaceId: owner.spaceId,
    botId: owner.botId,
    visible: routineVisibleWhere(null, false),
    memberUserId: null,
    ...fields,
  });

  async function routine(memberUserId: string | null = null) {
    return system.routine.create({
      data: {
        spaceId: owner.spaceId,
        botId: owner.botId,
        userId: owner.userId,
        memberUserId,
        threadId: owner.threadId,
        name: "Digest",
        prompt: "Summarize",
        crons: ["0 9 * * *"],
        timezone: "UTC",
        active: true,
      },
      select: { id: true },
    });
  }

  async function ran(
    routineId: string,
    minute: number,
    status: "completed" | "failed",
    reply?: string,
  ) {
    const task = await system.task.create({
      data: {
        spaceId: owner.spaceId,
        userId: owner.userId,
        botId: owner.botId,
        threadId: owner.threadId,
        prompt: "Summarize",
        status: "completed",
      },
    });
    const run = await system.run.create({
      data: {
        spaceId: owner.spaceId,
        userId: owner.userId,
        botId: owner.botId,
        threadId: owner.threadId,
        taskId: task.id,
        routineId,
        status,
        trigger: "routine",
        createdAt: at(minute),
        startedAt: at(minute),
        completedAt: at(minute + 1),
        ...(status === "failed" ? { error: "fetch failed" } : {}),
      },
    });
    if (reply) {
      await createThreadMessage(system, {
        threadId: owner.threadId,
        botId: owner.botId,
        runId: run.id,
        role: "bot",
        blocks: [{ kind: "text", text: reply }],
      });
    }
    return run.id;
  }

  it("lists a routine's runs newest first, with the first reply and the error", async () => {
    const { id } = await routine();
    await ran(id, 0, "completed", "Three orders shipped.");
    await ran(id, 10, "failed");
    await ran(id, 20, "completed", "Nothing new today.");
    const result = await runAsTenant(owner, () =>
      listRoutineRunsForBot(db.prisma, scope(), id, 2, []),
    );
    expect(result).toMatchObject({
      routineId: id,
      name: "Digest",
      runs: [
        { status: "completed", createdAt: at(20).toISOString(), reply: "Nothing new today." },
        { status: "failed", completedAt: at(11).toISOString() },
      ],
    });
    if ("error" in result) throw new Error(result.error);
    expect(result.runs[1]!.error).toEqual(expect.any(String));
    expect(result.runs[1]).not.toHaveProperty("reply");

    const listed = await runAsTenant(owner, () =>
      dozoWithLastRuns(
        db.prisma,
        { spaceId: owner.spaceId, memberUserId: null },
        { routines: [{ routineId: id }, { routineId: "none" }] },
      ),
    );
    expect(listed.routines).toEqual([
      { routineId: id, lastRun: { status: "completed", at: at(21).toISOString() } },
      { routineId: "none" },
    ]);
  });

  it("answers a routine the run may not see, or another chat's in a group, as not found", async () => {
    const own = await routine(owner.userId);
    await ran(own.id, 30, "completed", "Private news.");
    const shared = await runAsTenant(owner, () =>
      listRoutineRunsForBot(db.prisma, scope(), own.id, 5, []),
    );
    expect(shared).toEqual({ error: "Schedule not found." });
    const member = await runAsTenant(owner, () =>
      listRoutineRunsForBot(
        db.prisma,
        scope({ visible: routineVisibleWhere(owner.userId, false), memberUserId: owner.userId }),
        own.id,
        5,
        [],
      ),
    );
    expect(member).toMatchObject({ runs: [{ reply: "Private news." }] });

    const { id } = await routine();
    const inGroup = await runAsTenant(owner, () =>
      listRoutineRunsForBot(db.prisma, scope({ groupThreadId: randomUUID() }), id, 5, []),
    );
    expect(inGroup).toEqual({ error: "Schedule not found." });
  });
});

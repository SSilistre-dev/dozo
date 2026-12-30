import { randomUUID } from "node:crypto";
import type { BackgroundJob } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  provisionMessagingIdentity,
  routineVisibleWhere,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findRunNowRoutine, startRoutineRunNow } from "./dozo-routine-run-now.js";

// Runs on the branded tree only, against a migrated database (dozo/docker/postgres-tests.sh, in
// UTC and two other database time zones). The fork's unit gate has no database and skips it.
const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && url ? describe : describe.skip;

describePostgres("a bot starting a routine now (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let owner: { userId: string; spaceId: string; botId: string; threadId: string };
  const address = `dozo-routine-run-now-${randomUUID()}@example.test`;
  const enqueued: BackgroundJob[] = [];

  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    owner = await runAsSystem("routine run now fixture", () =>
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

  const deps = () => ({
    prisma: db.prisma,
    jobs: {
      enqueue: async (job: BackgroundJob) => {
        enqueued.push(job);
      },
    },
  });

  it("makes one routine run in the routine's chat, once per call, and none while it runs", async () => {
    await system.routine.create({
      data: {
        spaceId: owner.spaceId,
        botId: owner.botId,
        userId: owner.userId,
        name: "Digest",
        prompt: "Summarize the inbox",
        crons: ["0 9 * * *"],
        timezone: "UTC",
        active: false,
        modelProvider: "provider",
        modelId: "model",
      },
    });
    const start = (nonce: string) =>
      runAsTenant(owner, async () => {
        const routine = await findRunNowRoutine(
          db.prisma,
          {
            spaceId: owner.spaceId,
            botId: owner.botId,
            visible: routineVisibleWhere(owner.userId, false),
            memberUserId: null,
          },
          { name: "Digest" },
        );
        if ("error" in routine) throw new Error(routine.error);
        return startRoutineRunNow(deps(), {
          routine,
          userId: owner.userId,
          nonce,
          callingRoutineId: null,
        });
      });

    const nonce = `routine-run:${owner.userId}:${randomUUID()}`;
    const first = await start(nonce);
    if ("error" in first) throw new Error(first.error);
    expect(first.threadId).toBe(owner.threadId);
    const run = await system.run.findUniqueOrThrow({
      where: { id: first.id },
      omit: { prompt: false },
    });
    expect(run).toMatchObject({
      userId: owner.userId,
      status: "queued",
      trigger: "routine",
      clientNonce: nonce,
      modelProvider: "provider",
      modelId: "model",
      modelPinned: true,
      prompt: "Summarize the inbox",
      routinePromptSnapshot: true,
      routinePromptPluginFree: true,
      threadId: owner.threadId,
    });
    expect(enqueued).toHaveLength(1);

    // The same call again, as after an approval or a retry, returns its run.
    await expect(start(nonce)).resolves.toEqual(first);
    // Another call waits until this run is done.
    await expect(start(`routine-run:${owner.userId}:${randomUUID()}`)).resolves.toEqual({
      error: "It is already running.",
    });
    expect(await system.run.count({ where: { routineId: run.routineId } })).toBe(1);
    expect(enqueued).toHaveLength(1);
  });
});

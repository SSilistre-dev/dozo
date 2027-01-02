import { randomUUID } from "node:crypto";
import { createDb, createThreadEvents, runAsSystem, runAsTenant } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { MeetingService } from "./meetings/meeting-service.js";
import { MeetingEmulator } from "./providers/meeting/emulator/meeting-emulator.js";
import { GraphileJobPublisher } from "./runs/wakeups/wakeup.js";

// Runs on the branded tree only: a shared transcript counts against the plan's shared space.
const databaseUrl = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;
const FREE_SHARED_SPACE = 500 * 1024 * 1024;

describe.skipIf(!databaseUrl)("a shared meeting transcript and a full shared space", () => {
  it("keeps the meeting but no file, and posts no recap or event about one, until there is room", async () => {
    const { prisma, pool } = createDb(databaseUrl!);
    const jobs = new GraphileJobPublisher(pool);
    const events = createThreadEvents(prisma);
    const service = new MeetingService({ prisma, jobs, provider: new MeetingEmulator(), events });
    const [userId, spaceId, botId, filler] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const email = `${userId}@meeting.example.test`;
    const actor = { userId, spaceId, email, isDeploymentOwner: false };
    const before = await runAsSystem("seed a full shared space", async () => {
      const member = { organizationId: spaceId, userId, role: "owner", createdAt: new Date() };
      await prisma.user.create({ data: { id: userId, email, name: "Fixture" } });
      await prisma.organization.create({
        data: { id: spaceId, name: "Fixture", slug: spaceId, createdAt: new Date() },
      });
      await prisma.space.create({ data: { id: spaceId, organizationId: spaceId, name: "Home" } });
      await prisma.member.create({ data: { ...member, id: randomUUID() } });
      await prisma.spaceMember.create({ data: { ...member, id: randomUUID(), spaceId } });
      await prisma.bot.create({
        data: { id: botId, userId, spaceId, color: "ink", name: "Atlas" },
      });
      await prisma.thread.create({ data: { spaceId, botId, userId } });
      await prisma.routine.create({
        data: {
          spaceId,
          userId,
          botId,
          name: "After a meeting",
          prompt: "File the outcomes",
          crons: [],
          subscriptions: [{ kind: "event", topic: "meeting.transcript.ready" }],
          active: true,
        },
      });
      await prisma.artifact.create({
        data: {
          id: filler,
          spaceId,
          userId,
          name: "archive.zip",
          mimeType: "application/zip",
          size: FREE_SHARED_SPACE,
          hash: "hash",
          storageKey: `meeting-${filler}`,
        },
      });
      const settings = await prisma.deploymentSettings.findUnique({ where: { id: "default" } });
      await prisma.deploymentSettings.upsert({
        where: { id: "default" },
        create: { id: "default", modelCreditsEnabled: true },
        update: { modelCreditsEnabled: true },
      });
      return settings?.modelCreditsEnabled ?? false;
    });
    const attend = async () => {
      await service.join(actor, botId, "https://meet.google.com/abc-defg-hij", true);
      const { id } = (await service.list(actor, botId)).meetings[0]!;
      await service.leave(actor, id);
      await service.work({ sessionId: id, action: "transcript" });
      const read = await service.transcript(actor, id);
      expect(read.turns?.length).toBeGreaterThan(0);
      return {
        artifactAvailable: read.artifactAvailable,
        files: await prisma.artifact.count({ where: { meetingSessionId: id } }),
        recaps: await prisma.message.count({ where: { clientNonce: `meeting-recap:${id}` } }),
        events: await prisma.run.count({ where: { botId, trigger: "webhook" } }),
      };
    };
    try {
      await runAsTenant(actor, async () => {
        expect(await attend()).toEqual({
          artifactAvailable: false,
          files: 0,
          recaps: 0,
          events: 0,
        });
        await prisma.artifact.delete({ where: { id: filler } });
        expect(await attend()).toEqual({ artifactAvailable: true, files: 1, recaps: 1, events: 1 });
      });
    } finally {
      await runAsSystem("clean up", async () => {
        await prisma.deploymentSettings.update({
          where: { id: "default" },
          data: { modelCreditsEnabled: before },
        });
        await prisma.organization.deleteMany({ where: { id: spaceId } });
        await prisma.user.deleteMany({ where: { id: userId } });
      });
      await jobs.close();
      await pool.end();
    }
  });
});

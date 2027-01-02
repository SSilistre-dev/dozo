import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  InstructionConflictError,
  loadBotInstructionHistories,
  writeBotInstructions,
} from "./bots/bot-instructions.js";
import { createDb } from "./database/client.js";
import { asSystem, runAsTenant } from "./database/row-security.js";

const describePostgres =
  process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL ? describe : describe.skip;

describePostgres("bot instructions during a rolling upgrade", () => {
  it("orders old and new edits together and keeps Undo on the latest version", async () => {
    const db = createDb(process.env.DATABASE_URL!);
    const system = asSystem(db.prisma);
    const spaceId = randomUUID();
    const userId = randomUUID();
    const actor = { spaceId, userId };
    const botId = randomUUID();
    const where = { targetKind: "bot_instructions", targetId: botId };
    const createdAt = "2027-04-05T00:59:59.123Z";
    try {
      await system.user.create({
        data: { id: userId, name: "Owner", email: `${userId}@example.test`, emailVerified: true },
      });
      await system.organization.create({
        data: { id: spaceId, name: "Team", slug: spaceId, createdAt: new Date() },
      });
      await system.space.create({ data: { id: spaceId, organizationId: spaceId, name: "Home" } });
      const bot = await system.bot.create({
        data: { id: botId, ...actor, name: "Helper", color: "test", instructions: "A" },
      });

      await runAsTenant(actor, async () => {
        // The previous API and worker prepend the replaced text and keep just 20 JSON entries.
        const oldWrite = async (text: string | null) => {
          const id = randomUUID();
          await db.prisma.$executeRaw`
            UPDATE bots
            SET instructions = COALESCE(${text}::text, "instructionHistory"->0->>'instructions'),
                "instructionHistory" = jsonb_build_array(jsonb_build_object(
                  'id', ${id}::text, 'instructions', instructions, 'createdAt', ${createdAt}::text,
                  'reason', ${text === null ? "Restore" : "Worker edit"}::text
                )) || ("instructionHistory" - 19)
            WHERE id = ${botId}`;
          return id;
        };
        const write = (change: Omit<Parameters<typeof writeBotInstructions>[1], "botId">) =>
          db.prisma.$transaction((tx) => writeBotInstructions(tx, { botId, ...change }));
        const history = async () =>
          (await loadBotInstructionHistories(db.prisma, [bot])).get(botId)!;

        const first = await write({ instructions: "B", reason: "Manual edit" });
        const second = await oldWrite("C");
        expect(await history()).toEqual([
          { id: second, instructions: "B", reason: "Worker edit", createdAt },
          expect.objectContaining({ id: first, instructions: "A" }),
        ]);
        await expect(
          write({ versionId: first!, expectedInstructions: "C", undo: true, reason: "Undo" }),
        ).rejects.toBeInstanceOf(InstructionConflictError);
        await write({ versionId: second, expectedInstructions: "C", undo: true, reason: "Undo" });
        const restored = await oldWrite(null);
        const entry = await db.prisma.contentRevision.findUnique({ where: { id: restored } });
        expect(entry).toMatchObject({
          ...where,
          ...actor,
          revision: 4,
          content: "B",
          afterContent: "C",
          reason: "Restore",
        });

        for (let i = 0; i < 20; i++) await oldWrite(`Edit ${i}`);
        const capped = await db.prisma.bot.findUniqueOrThrow({ where: { id: botId } });
        expect(capped.instructionHistory).toHaveLength(20);
        expect(await history()).toHaveLength(24);
        await write({ versionId: second, expectedInstructions: "Edit 19", reason: "Restore" });
        expect(await db.prisma.bot.findUnique({ where: { id: botId } })).toMatchObject({
          instructions: "B",
        });
      });

      const other = { userId, spaceId: randomUUID() };
      expect(await runAsTenant(other, () => db.prisma.contentRevision.count({ where }))).toBe(0);
      await system.bot.delete({ where: { id: botId } });
      expect(await system.contentRevision.count({ where })).toBe(0);
    } finally {
      await system.organization.deleteMany({ where: { id: spaceId } });
      await system.user.deleteMany({ where: { id: userId } });
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });
});

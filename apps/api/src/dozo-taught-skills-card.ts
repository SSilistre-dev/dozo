// A skill's draft card in the thread: its earlier updates are brought to the skill's new steps.
import type { SkillPlaybook } from "@rakazo/contracts";
import type { Prisma } from "@rakazo/db";
import { readJsonColumn, storedMessageBlocks } from "@rakazo/db";
import * as z from "zod";

/** How many of a thread's latest bot messages are looked through for a skill's card. */
const CARD_MESSAGES = 100;

const CardEventPayload = z
  .object({ messageId: z.string(), blocks: z.array(z.unknown()) })
  .passthrough()
  .nullable();

/**
 * The thread's earlier updates of a skill's card hold the steps as they were. Once its steps no
 * longer type text verbatim, those copies are brought to the new steps too, in the caller's
 * transaction, so the text is left nowhere in the thread's history. A payload in another shape
 * is left as it is.
 */
export async function rewriteCardEvents(
  tx: Prisma.TransactionClient,
  skill: { id: string; botId: string },
  playbook: SkillPlaybook,
) {
  const bot = await tx.bot.findUnique({ where: { id: skill.botId }, include: { thread: true } });
  if (!bot?.thread) return;
  const threadId = bot.thread.id;
  const messages = await tx.message.findMany({
    where: { threadId, role: "bot" },
    orderBy: { seq: "desc" },
    take: CARD_MESSAGES,
  });
  const cards = messages.flatMap((message) =>
    storedMessageBlocks(message).some(
      (block) => block.kind === "skill_draft" && block.skillId === skill.id,
    )
      ? [message.id]
      : [],
  );
  if (!cards.length) return;
  // The message id stays plain in a sealed payload, so it can be looked up.
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM events WHERE "threadId" = ${threadId} AND payload->>'messageId' = ANY(${cards})`;
  const events = await tx.event.findMany({ where: { id: { in: rows.map((row) => row.id) } } });
  for (const event of events) {
    const payload = readJsonColumn(
      CardEventPayload,
      event.payload,
      { table: "events", column: "payload", id: event.id },
      { fallback: null },
    );
    if (!payload) continue;
    const blocks = payload.blocks.map((block) => {
      const card = SkillCard.safeParse(block);
      return card.success && card.data.skillId === skill.id ? { ...card.data, playbook } : block;
    });
    await tx.event.update({
      where: { id: event.id },
      data: { payload: { ...payload, blocks } as never },
    });
  }
}

const SkillCard = z.object({ kind: z.literal("skill_draft"), skillId: z.string() }).passthrough();

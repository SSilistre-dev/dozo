import type { PrismaClient } from "@rakazo/db";
import { storedMessageBlocks } from "@rakazo/db";
import { conversationLine } from "./dozo-direct-handoff.prompt.js";
import {
  neutralizeSpeakerLabels,
  speakerName,
  USER_SPEAKER,
} from "./runtime/context/history-speakers.js";

// The part of the handing chat the next bot reads (see dozo-direct-handoff.ts).

/** The part of the handing chat the next bot reads: its latest messages, within a size. */
export const HANDOFF_CONTEXT_MESSAGES = 20;
const HANDOFF_CONTEXT_MESSAGE_CHARS = 1_000;
export const HANDOFF_CONTEXT_CHARS = 6_000;

/**
 * Text with zero-width and other format characters dropped, every line break made a newline and
 * the spaces that open a line made plain, so a label behind any of them reaches the neutralizer.
 */
function plainLineStarts(text: string): string {
  return text
    .replace(/\p{Cf}/gu, "")
    .replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n")
    .replace(/^[\p{Zs}\t]+/gmu, (lead) => lead.replace(/\p{Zs}/gu, " "));
}

/**
 * The latest text of the chat, oldest first, each message and the whole kept within a size. Each
 * message is labelled with its speaker, and a line inside it that looks like a label is
 * neutralized, so quoted text cannot pass for the user speaking.
 */
export async function recentConversation(
  prisma: PrismaClient,
  threadId: string,
  bot: { id: string; name: string },
): Promise<string> {
  const rows = await prisma.message.findMany({
    where: { threadId, role: { in: ["user", "bot"] } },
    orderBy: { seq: "desc" },
    take: HANDOFF_CONTEXT_MESSAGES,
    select: { id: true, role: true, botId: true, blocks: true },
  });
  const lines: string[] = [];
  let used = 0;
  for (const row of rows) {
    if (row.role === "bot" && row.botId !== bot.id) continue;
    const text = plainLineStarts(
      storedMessageBlocks(row)
        .flatMap((block) => (block.kind === "text" ? [block.text] : []))
        .join("\n"),
    ).trim();
    if (!text) continue;
    const clipped =
      text.length > HANDOFF_CONTEXT_MESSAGE_CHARS
        ? `${text.slice(0, HANDOFF_CONTEXT_MESSAGE_CHARS - 1)}…`
        : text;
    const speaker = row.role === "bot" ? speakerName(bot.name) : USER_SPEAKER;
    const line = conversationLine(speaker, neutralizeSpeakerLabels(clipped));
    if (used + line.length > HANDOFF_CONTEXT_CHARS) break;
    lines.unshift(line);
    used += line.length + 1;
  }
  return lines.join("\n");
}

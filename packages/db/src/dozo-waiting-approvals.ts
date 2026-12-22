import type { DozoWaitingWork } from "@rakazo/contracts";
import { isApprovalAskBlock } from "@rakazo/core";
import { GUEST_ROLE } from "./billing/billing.js";
import { visibleBotSql } from "./bots/bot-access.js";
import type { PrismaClient } from "./database/client.js";
import { runAsSystem } from "./database/row-security.js";
import { homeOrganizationId } from "./spaces/spaces.js";
import { pendingAskIn } from "./threads/message-blocks.js";

/** How many of the newest cards the list carries. */
const DOZO_WAITING_APPROVALS_SHOWN = 20;
// ponytail: the count stops here; a person with more waiting cards sees this many.
const WAITING_APPROVALS_SCAN = 100;

type Candidate = {
  messageId: string;
  runId: string;
  spaceId: string;
  botId: string;
  botName: string;
  groupId: string | null;
  threadId: string;
  chatId: string | null;
  effectIds: string[];
};

/**
 * The approval cards waiting for this person in the Spaces the inbox shows around `spaceId`
 * (countUnreadInboxChats): their own runs', and another member's they may answer as the Space's
 * or the run bot's owner (dozoAnswersFor), in chats they can open. Newest first. A card's fields
 * other than its kind and status may be sealed, so the SQL finds each waiting run's newest ask
 * and its intended effects, and the card is read through the client, which opens it.
 */
export function dozoWaitingApprovals(
  prisma: PrismaClient,
  { userId, spaceId }: { userId: string; spaceId: string },
): Promise<DozoWaitingWork["approvals"]> {
  // Cross-Space RLS bypass is restricted to this user's memberships.
  return runAsSystem("list the approval cards waiting for the member", async () => {
    const organizationId = await homeOrganizationId(prisma, { userId, spaceId });
    const candidates = await prisma.$queryRaw<Candidate[]>`
      WITH member_spaces AS (
        SELECT m."spaceId", m.role FROM space_members m
        JOIN member o ON o."organizationId" = m."organizationId" AND o."userId" = m."userId"
        WHERE m."userId" = ${userId}
          AND (m."organizationId" = ${organizationId} OR o.role = ${GUEST_ROLE})
      )
      SELECT c.id AS "messageId", r.id AS "runId", r."spaceId", r."botId", b.name AS "botName",
        t."groupId", c."threadId", dc."threadId" AS "chatId",
        ARRAY(SELECT e.id FROM external_effects e
          WHERE e."runId" = r.id AND e.status = 'intended') AS "effectIds"
      FROM runs r
      JOIN member_spaces s ON s."spaceId" = r."spaceId"
      JOIN bots b ON b.id = r."botId" AND b."spaceId" = r."spaceId"
      CROSS JOIN LATERAL (
        SELECT m.id, m."threadId", m."createdAt" FROM messages m
        WHERE m."runId" = r.id AND m.role = 'bot' AND m.blocks @> '[{"kind":"ask"}]'::jsonb
        ORDER BY m.seq DESC LIMIT 1
      ) c
      JOIN threads t ON t.id = c."threadId"
      LEFT JOIN dozo_bot_chats dc ON dc."threadId" = c."threadId"
      WHERE r.status = 'waiting_input'
        AND (t."memberUserId" IS NULL OR t."memberUserId" = ${userId})
        -- Only chats the inbox lists and the card opens in (unreadInboxChat's rules).
        AND b."archivedAt" IS NULL
        AND t."externalConversationId" IS NULL AND t."helperBotId" IS NULL
        AND (dc."threadId" IS NULL OR dc."archivedAt" IS NULL)
        AND (t."groupId" IS NULL OR EXISTS (SELECT 1 FROM chat_groups g
          WHERE g.id = t."groupId" AND g."archivedAt" IS NULL))
        -- Their own run's only while they still see its bot; the owners below always do.
        AND ((r."userId" = ${userId} AND ${visibleBotSql(userId, false, "b")})
          OR b."userId" = ${userId}
          OR 'owner' = ANY(string_to_array(replace(s.role, ' ', ''), ',')))
        AND EXISTS (SELECT 1 FROM external_effects e
          WHERE e."runId" = r.id AND e.status = 'intended')
      ORDER BY c."createdAt" DESC
      LIMIT ${WAITING_APPROVALS_SCAN}`;
    if (!candidates.length) return { count: 0, items: [] };
    const messages = await prisma.message.findMany({
      where: { id: { in: candidates.map((candidate) => candidate.messageId) } },
      select: { id: true, blocks: true, createdAt: true },
    });
    const byId = new Map(messages.map((message) => [message.id, message]));
    const cards = candidates.flatMap((candidate) => {
      const message = byId.get(candidate.messageId);
      const ask = message && pendingAskIn(message)?.ask;
      if (
        !message ||
        !ask?.approvalEffectId ||
        !isApprovalAskBlock(ask) ||
        !candidate.effectIds.includes(ask.approvalEffectId)
      )
        return [];
      return [
        {
          spaceId: candidate.spaceId,
          botId: candidate.botId,
          groupId: candidate.groupId,
          threadId: candidate.threadId,
          chatId: candidate.chatId,
          runId: candidate.runId,
          botName: candidate.botName,
          title: ask.text,
          createdAt: message.createdAt.toISOString(),
        },
      ];
    });
    return { count: cards.length, items: cards.slice(0, DOZO_WAITING_APPROVALS_SHOWN) };
  });
}

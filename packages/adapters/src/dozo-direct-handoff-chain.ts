import { MessageBlock } from "@rakazo/contracts";
import { botMessageContext, nextBotMessageHop } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { readMessageBlocks } from "@rakazo/db";

// The chain of direct handoffs behind a run, traced back through the runs that wrote them
// (see dozo-direct-handoff.ts).

/** Handoffs a chain may take after the user's last turn before one of its bots must stop. */
export const HANDOFF_CHAIN_MAX = 3;

export type HandoffBlock = Extract<MessageBlock, { kind: "handoff" }>;

export const DELIVERY_PREFIX = "dozo-handoff:";

/**
 * The direct handoffs that led to this run since the user's last turn, traced back through the
 * runs that wrote them: the bots that handed it on, how many handoffs there were (stopping past
 * the cap) and the hop the next one takes. A message that lost entries, a handoff that does not
 * parse, or a link that cannot be followed leaves the chain unverified.
 */
export async function handoffChain(prisma: PrismaClient, sourceMessageId: string | null) {
  const bots: string[] = [];
  let hop = 1;
  let sourceId = sourceMessageId;
  for (let handoffs = 0; ; handoffs++) {
    const message = sourceId
      ? await prisma.message.findUnique({
          where: { id: sourceId },
          select: { id: true, blocks: true, clientNonce: true },
        })
      : null;
    const read = message ? readMessageBlocks(message) : { blocks: [], intact: true };
    const handoff = read.blocks.find((block): block is HandoffBlock => block.kind === "handoff");
    if (handoffs === 0)
      hop = nextBotMessageHop(handoff?.hop ?? botMessageContext(read.blocks)?.hop);
    const unverified = { intact: false, bots, handoffs, hop };
    if (!read.intact || (handoff && !MessageBlock.safeParse(handoff).success)) return unverified;
    if (!handoff || handoffs >= HANDOFF_CHAIN_MAX) return { intact: true, bots, handoffs, hop };
    const handingRunId = message?.clientNonce?.startsWith(DELIVERY_PREFIX)
      ? message.clientNonce.slice(DELIVERY_PREFIX.length).split(":")[0]
      : undefined;
    const handing = handingRunId
      ? await prisma.run.findUnique({
          where: { id: handingRunId },
          select: { botId: true, sourceMessageId: true },
        })
      : null;
    if (!handing || handing.botId !== handoff.fromBotId) return unverified;
    bots.push(handing.botId);
    sourceId = handing.sourceMessageId;
  }
}

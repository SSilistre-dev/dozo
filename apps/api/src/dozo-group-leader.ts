import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import {
  IsolationError,
  lockSpaceGroup,
  readDozoGroupLeader,
  writeDozoGroupLeader,
} from "@rakazo/db";
import type { RouterContext } from "./routes/context.js";

/** A leader was picked that is not an active member of the group. */
export class GroupLeaderNotMemberError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "Only a member of this group can lead it.");
    this.name = "GroupLeaderNotMemberError";
  }
}

/**
 * Who a message reaches when a group has a leader: the leader alone, when the message names
 * nobody and the leader is among the members it would reach. Undefined leaves the send as it was.
 */
export function leaderTarget(
  leader: string | null,
  targetBotIds: readonly string[],
  namesNobody: boolean,
): string | undefined {
  return namesNobody && leader !== null && targetBotIds.includes(leader) ? leader : undefined;
}

/** `leaderTarget` for a group send, read in its transaction (anchored in thread-target.ts). */
export async function dozoGroupLeaderTarget(
  tx: Prisma.TransactionClient,
  groupId: string,
  targetBotIds: readonly string[],
  namesNobody: boolean,
): Promise<string | undefined> {
  if (!namesNobody) return undefined;
  return leaderTarget(await readDozoGroupLeader(tx, groupId), targetBotIds, namesNobody);
}

/**
 * A group's leader. Anyone who may edit the group (any member of its Space) reads and sets it, and
 * a change signals the Space as a group edit does.
 */
export function dozoGroupLeaderRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  return {
    dozoGroupLeader: {
      get: authed.dozoGroupLeader.get.handler(async ({ context, input }) => {
        const group = await deps.prisma.chatGroup.findFirst({
          where: { id: input.groupId, spaceId: context.actor.spaceId },
          select: { id: true },
        });
        if (!group) throw new IsolationError();
        return { botId: await readDozoGroupLeader(deps.prisma, group.id) };
      }),
      set: authed.dozoGroupLeader.set.handler(async ({ context, input }) => {
        const { actor } = context;
        const botId = input.botId;
        await deps.prisma.$transaction(async (tx) => {
          await lockSpaceGroup(tx, actor, input.groupId);
          const group = await tx.chatGroup.findFirst({
            where: { id: input.groupId, spaceId: actor.spaceId, archivedAt: null },
            select: { id: true },
          });
          if (!group) throw new IsolationError();
          if (botId !== null) {
            const member = await tx.chatGroupMember.findFirst({
              where: { groupId: group.id, botId, bot: { archivedAt: null } },
              select: { id: true },
            });
            if (!member) throw new GroupLeaderNotMemberError();
          }
          await writeDozoGroupLeader(tx, { groupId: group.id, spaceId: actor.spaceId, botId });
        });
        void deps.events?.publishRosterChange?.({ spaceIds: [actor.spaceId] });
        return { botId };
      }),
    },
  };
}

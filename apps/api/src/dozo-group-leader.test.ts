import { createRouterClient } from "@orpc/server";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { IsolationError } from "@rakazo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dozoGroupLeaderRoutes, dozoGroupLeaderTarget, leaderTarget } from "./dozo-group-leader.js";
import type { RouterDeps } from "./router.js";
import { createRouterContext } from "./routes/context.js";

describe("a group leader's share of a group send", () => {
  const members = ["bot-a", "bot-b", "bot-c"];

  it("gives a message that names nobody to the leader alone", () => {
    expect(leaderTarget("bot-b", members, true)).toBe("bot-b");
  });

  it("leaves the send as it was when the leader is not among the members it reaches", () => {
    expect(leaderTarget("bot-gone", members, true)).toBeUndefined();
    expect(leaderTarget(null, members, true)).toBeUndefined();
  });

  it("leaves a message that names a member, or replies to one, to its own routing", () => {
    expect(leaderTarget("bot-b", ["bot-a"], false)).toBeUndefined();
  });

  it("reads the leader in the send's transaction only when the message names nobody", async () => {
    const $queryRaw = vi.fn(async () => [{ botId: "bot-b" }]);
    const tx = { $queryRaw } as unknown as Prisma.TransactionClient;
    expect(await dozoGroupLeaderTarget(tx, "group-1", members, false)).toBeUndefined();
    expect($queryRaw).not.toHaveBeenCalled();
    expect(await dozoGroupLeaderTarget(tx, "group-1", members, true)).toBe("bot-b");
  });
});

/** Groups by id (their Space, and whether archived), their active members, and the stored leader. */
const state = {
  groups: new Map<string, { spaceId: string; archived: boolean }>(),
  members: new Set<string>(),
  leader: null as string | null,
};
const publishRosterChange = vi.fn();
const prisma = {
  $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
    if (strings.join("?").includes("dozo_group_leaders"))
      return state.leader ? [{ botId: state.leader }] : [];
    const [rows, , ids] = values as [Prisma.Sql, Prisma.Sql, string[]];
    if (!rows.sql.includes('FROM "chat_groups"') || !strings.join("?").includes("FOR NO KEY UPDATE"))
      throw new Error("expected a group lock");
    return ids.filter((id) => state.groups.get(id)?.spaceId === rows.values[0]).map((id) => ({ id }));
  },
  $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
    state.leader = strings.join("?").includes("INSERT") ? String(values[1]) : null;
    return 1;
  },
  $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({ ...prisma }),
  chatGroup: {
    findFirst: async ({
      where,
    }: {
      where: { id: string; spaceId?: string; archivedAt?: null };
    }) => {
      const group = state.groups.get(where.id);
      if (!group || group.spaceId !== where.spaceId) return null;
      if (group.archived && "archivedAt" in where) return null;
      return { id: where.id };
    },
  },
  chatGroupMember: {
    findFirst: async ({ where }: { where: { botId: string } }) =>
      state.members.has(where.botId) ? { id: `member-${where.botId}` } : null,
  },
  space: { findUnique: async () => null },
};

const actor = { userId: "ada", spaceId: "space-1", email: "a@x.test", isDeploymentOwner: false };

function client() {
  const ctx = createRouterContext({
    prisma,
    events: { notify: () => undefined, publishSpaceChange: () => undefined, publishRosterChange },
    env: {},
  } as unknown as RouterDeps);
  return createRouterClient(dozoGroupLeaderRoutes(ctx), { context: { actor } }).dozoGroupLeader;
}

describe("group leader routes", () => {
  beforeEach(() => {
    state.groups = new Map([
      ["group-1", { spaceId: "space-1", archived: false }],
      ["group-old", { spaceId: "space-1", archived: true }],
      ["group-elsewhere", { spaceId: "space-2", archived: false }],
    ]);
    state.members = new Set(["bot-a"]);
    state.leader = null;
    publishRosterChange.mockClear();
  });

  it("sets, reads and clears a member as leader, telling the Space each time", async () => {
    expect(await client().set({ groupId: "group-1", botId: "bot-a" })).toEqual({ botId: "bot-a" });
    expect(await client().get({ groupId: "group-1" })).toEqual({ botId: "bot-a" });
    expect(await client().set({ groupId: "group-1", botId: null })).toEqual({ botId: null });
    expect(await client().get({ groupId: "group-1" })).toEqual({ botId: null });
    expect(publishRosterChange).toHaveBeenCalledTimes(2);
    expect(publishRosterChange).toHaveBeenCalledWith({ spaceIds: ["space-1"] });
  });

  it("refuses a bot that is not a member, and changes nothing", async () => {
    const refused = await client()
      .set({ groupId: "group-1", botId: "bot-x" })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ClientError);
    expect(refused).toMatchObject({
      name: "GroupLeaderNotMemberError",
      message: "Only a member of this group can lead it.",
    });
    expect(state.leader).toBeNull();
    expect(publishRosterChange).not.toHaveBeenCalled();
  });

  it("hides a group outside the Space, and refuses to change an archived one", async () => {
    await expect(client().get({ groupId: "group-gone" })).rejects.toBeInstanceOf(IsolationError);
    await expect(client().get({ groupId: "group-elsewhere" })).rejects.toBeInstanceOf(
      IsolationError,
    );
    await expect(
      client().set({ groupId: "group-elsewhere", botId: null }),
    ).rejects.toBeInstanceOf(IsolationError);
    await expect(client().set({ groupId: "group-gone", botId: null })).rejects.toBeInstanceOf(
      IsolationError,
    );
    await expect(client().set({ groupId: "group-old", botId: null })).rejects.toBeInstanceOf(
      IsolationError,
    );
    expect(publishRosterChange).not.toHaveBeenCalled();
  });
});

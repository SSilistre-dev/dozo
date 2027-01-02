import { expect, it } from "vitest";
import { personalOrganizationSlug } from "../account/bootstrap-user.js";
import type { PrismaClient } from "../database/client.js";
import { createRepos } from "./bot-repository.js";
import { commitBotUpdate } from "./bot-update.js";

const actor = {
  userId: "owner",
  spaceId: "home",
  email: "owner@example.test",
  isDeploymentOwner: false,
};

function fixture(initial: string, joined = false) {
  const thread = { id: "main", reads: [], messages: [], runs: [] };
  const row = {
    userId: actor.userId,
    spaceId: actor.spaceId,
    id: "first",
    name: "Example",
    color: "#000000",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    conversationMode: initial,
    archivedAt: null,
    primaryForUserId: actor.userId as string | null,
    proactiveEnabled: true,
    thread,
    memberThreads: [{ ...thread, id: "member-chat" }],
    runs: [],
    space: {
      isDefault: true,
      createdByUserId: actor.userId,
      organization: { slug: personalOrganizationSlug(actor.userId) },
      memberships: joined ? [{ id: "new-member" }] : [],
    },
  };
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray) =>
      sql.join("").includes("FROM bots") ? [row] : [],
    bot: {
      findFirst: async ({ where }: { where: { conversationMode?: string } }) =>
        !where.conversationMode || row.conversationMode === where.conversationMode ? row : null,
      findUnique: async () => row,
      updateMany: async () => ({ count: 0 }),
      update: async ({ data }: { data: object }) => Object.assign(row, data),
    },
    thread: { findUnique: async () => thread },
    threadRead: { findMany: async () => [] },
    messagingLinkCode: { deleteMany: async () => ({ count: 0 }) },
    messagingIdentity: { deleteMany: async () => ({ count: 0 }) },
  };
  const prisma = {
    $transaction: async (work: (client: typeof tx) => unknown) => work(tx),
    $queryRaw: async () => [],
    bot: { findMany: async () => [row] },
    run: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const repos = createRepos(prisma);
  const view = async () => (await repos.listBots(actor))[0];
  const star = async () =>
    (await repos.listSpaceBotsForSpaces([actor.spaceId], actor.userId))[0]?.isPrimary;
  const save = ({
    conversationMode,
    ...flags
  }: {
    conversationMode?: "shared" | "private";
    isPrimary?: boolean;
    proactiveEnabled?: boolean;
  }) =>
    commitBotUpdate(
      {
        actor,
        prisma,
        notify: async () => undefined,
        spaceId: actor.spaceId,
        threadId: row.conversationMode === "shared" ? thread.id : "member-chat",
        botId: row.id,
        data: conversationMode ? { conversationMode } : {},
        emitBotUpdated: true,
        ...flags,
      },
      (async () => ({ seq: 1 })) as never,
    );
  return { row, view, star, save };
}

it("hides stale shared flags and refuses both writes before and after a member joins", async () => {
  for (const joined of [false, true]) {
    const { view, star, save } = fixture("shared", joined);
    const current = await view();
    expect(current).toMatchObject({
      canBePrimary: false,
      isPrimary: false,
      proactiveEnabled: false,
      spaceShared: joined,
    });
    if (!joined) expect(current).toMatchObject({ dozoShowConversationMode: true });
    expect(await star()).toBe(false);
    await expect(save({ isPrimary: true })).rejects.toMatchObject({ kind: "CONFLICT" });
    await expect(save({ proactiveEnabled: true })).rejects.toMatchObject({ kind: "CONFLICT" });
  }
});

it("requires fresh consent on a switch to private and clears it on sharing", async () => {
  const { row, view, star, save } = fixture("shared");
  await save({ conversationMode: "private" });
  expect(await view()).toMatchObject({
    canBePrimary: true,
    isPrimary: false,
    proactiveEnabled: false,
  });
  await expect(save({ proactiveEnabled: true })).rejects.toMatchObject({ kind: "CONFLICT" });
  await save({ isPrimary: true });
  await save({ proactiveEnabled: true });
  row.space.memberships = [{ id: "new-member" }];
  expect(await view()).toMatchObject({
    spaceShared: true,
    threadId: "member-chat",
    isPrimary: true,
    proactiveEnabled: true,
  });
  expect(await star()).toBe(true);
  await save({ conversationMode: "shared" });
  expect(row).toMatchObject({ primaryForUserId: null, proactiveEnabled: false });
  expect(await star()).toBe(false);
});

it("does not offer another creator's private bot as the viewer's assistant", async () => {
  const { row, view, star } = fixture("private", true);
  row.userId = "other";
  expect(await view()).toMatchObject({
    canBePrimary: false,
    isPrimary: false,
    proactiveEnabled: false,
  });
  expect(await star()).toBe(false);
});

import type { Actor, Bot } from "@rakazo/contracts";
import { FIRST_BOT_SPAWN_KEY } from "@rakazo/contracts";
import { expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { enqueueBotIntroRun, mainRole, withModelRoles } from "../router-test-support.js";

const actor = {
  spaceId: "home",
  userId: "owner",
  email: "owner@example.test",
  isDeploymentOwner: false,
} satisfies Actor;

async function intro(
  patch: Partial<Bot>,
  { creator = actor.userId, current = true, isDefault = true } = {},
) {
  const bot = {
    id: "first",
    ownerId: actor.userId,
    spaceId: actor.spaceId,
    threadId: "member-chat",
    spawnKey: FIRST_BOT_SPAWN_KEY,
    conversationMode: "private",
    ...patch,
  } as Bot;
  const survey = vi.fn(async () => ({ use: "work", reason: "private-survey-marker" }));
  const apps = vi.fn(async () => [{ provider: "gmail" }]);
  const prompts: string[] = [];
  const tx = {
    $queryRaw: async () => [{ id: bot.threadId }],
    thread: { findFirst: async () => (current ? { id: bot.threadId } : null) },
    run: {
      findFirst: async () => null,
      create: async ({ data }: { data: { prompt: string } }) => {
        prompts.push(data.prompt);
        return { id: "intro" };
      },
    },
  };
  const deps = {
    prisma: {
      $transaction: async (work: (client: typeof tx) => unknown) => work(tx),
      deploymentSettings: { findUnique: async () => null },
      userModelPreference: {
        findFirst: async () => ({ modelId: "demo", credential: { id: "one", provider: "test" } }),
      },
      user: { findUnique: async () => ({ name: "Example" }) },
      space: { findUnique: async () => ({ name: "Home", isDefault, createdByUserId: creator }) },
      signupSurvey: { findUnique: survey },
      connection: { findMany: apps },
    },
    jobs: { enqueue: async () => undefined },
    env: { agentRuntime: "pi" },
  } as unknown as RouterDeps;
  withModelRoles(deps.prisma, [mainRole(actor, "test", "demo")]);
  await enqueueBotIntroRun(deps, actor, bot);
  return { prompts, survey, apps };
}

it("greets shared and other ineligible bots without reading account context", async () => {
  for (const { prompts, survey, apps } of await Promise.all([
    intro({ conversationMode: "shared", spaceShared: false }),
    intro({ conversationMode: "shared", spaceShared: true }),
    intro({ conversationMode: undefined }),
    intro({ spawnKey: null }),
    intro({ archivedAt: new Date(0).toISOString() }),
    intro({ ownerId: "other" }),
    intro({ spaceId: "other" }),
    intro({}, { creator: "other" }),
    intro({}, { isDefault: false }),
  ])) {
    expect(survey).not.toHaveBeenCalled();
    expect(apps).not.toHaveBeenCalled();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toMatch(/private-survey-marker|Gmail/);
  }
});

it("keeps private context after a member joins but drops a moved chat", async () => {
  const { prompts } = await intro({ spaceShared: true });
  expect(prompts[0]).toContain("private-survey-marker");
  expect(prompts[0]).toContain("Gmail");
  expect((await intro({}, { current: false })).prompts).toHaveLength(0);
});

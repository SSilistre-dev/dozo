import { describe, expect, it } from "vitest";
import { assemblyTiming } from "./runs/assembly/assembly-timing.js";
import { loadRunRecords } from "./runs/assembly/run-assembly-records.js";

type Input = Parameters<typeof loadRunRecords>;

// The thread and Space lookups answer. The remaining reads fail so assembly stops after its
// first batch of queries.
function recordingPrisma(thread?: { botId: string | null; groupId?: string }) {
  const calls: Array<{ query: string; args: unknown }> = [];
  const chatLookups: string[] = [];
  const queryRaw = async (sql: TemplateStringsArray | { text: string }, id: string) => {
    if ("text" in sql) {
      if (!sql.text.includes("FROM spaces s")) throw new Error("unexpected query");
      return [
        {
          organizationId: "org-1",
          allowPersonalPlugins: true,
          memberIds: ["user-1"],
          library: [],
          hidden: [],
          labs: [],
          timezone: null,
          composerModelPicker: null,
        },
      ];
    }
    if (!sql.join("?").includes("FROM dozo_bot_chats")) throw new Error("unexpected query");
    chatLookups.push(id);
    return [{ botId: "bot-1" }];
  };
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, method: string) => (args: unknown) => {
          calls.push({ query: `${name}.${method}`, args });
          if (thread && name === "thread" && method === "findUniqueOrThrow")
            return Promise.resolve({ id: "chat-1", ...thread });
          return Promise.reject(new Error("no database"));
        },
      },
    );
  const prisma = new Proxy(
    {},
    { get: (_target, name: string) => (name === "$queryRaw" ? queryRaw : model(name)) },
  );
  return { prisma, calls, chatLookups };
}

async function firstBatch(thread?: { botId: string | null; groupId?: string }) {
  const { prisma, calls, chatLookups } = recordingPrisma(thread);
  const hold = {
    deps: { prisma, memoryProviders: { resolve: async () => null } },
    run: {
      id: "run-1",
      botId: "bot-1",
      spaceId: "space-1",
      threadId: "chat-1",
      userId: "user-1",
      trigger: "user",
    },
    secrets: [],
  } as unknown as Input[1];
  await expect(
    loadRunRecords({ contextStrategy: "current" } as unknown as Input[0], hold, {
      saved: { pinnedTurnModels: null },
      timing: assemblyTiming(),
    } as unknown as Input[2]),
  ).rejects.toThrow("no database");
  return { calls, chatLookups };
}

describe("records listed in the system prompt", () => {
  it("are read in creation order, so the cached prompt prefix survives a row update", async () => {
    const { calls } = await firstBatch();
    const order = [{ createdAt: "asc" }, { id: "asc" }];
    for (const query of ["connection.findMany", "taughtSkill.findMany"])
      expect(calls.find((call) => call.query === query)?.args).toMatchObject({ orderBy: order });
  });

  it("resolves the bot of an extra chat once without an extra query for main or group chats", async () => {
    expect((await firstBatch({ botId: null })).chatLookups).toEqual(["chat-1"]);
    expect((await firstBatch({ botId: "bot-1" })).chatLookups).toEqual([]);
    expect((await firstBatch({ botId: null, groupId: "group-1" })).chatLookups).toEqual([]);
  });
});

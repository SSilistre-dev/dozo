import { describe, expect, it } from "vitest";
import { assemblyTiming } from "./runs/assembly/assembly-timing.js";
import { loadRunRecords } from "./runs/assembly/run-assembly-records.js";

type Input = Parameters<typeof loadRunRecords>;

// Records every prisma query a run makes; each one fails, so loading stops early. The one that
// answers is the Space read the connection list waits for: it finds no organization.
function recordingPrisma() {
  const calls: Array<{ query: string; args: unknown }> = [];
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, method: string) => (args: unknown) => {
          calls.push({ query: `${name}.${method}`, args });
          if (name === "space" && method === "findFirst") return Promise.resolve(null);
          return Promise.reject(new Error("no database"));
        },
      },
    );
  const prisma = new Proxy({}, { get: (_target, name: string) => model(name) });
  return { prisma, calls };
}

describe("records listed in the system prompt", () => {
  it("are read in creation order, so the cached prompt prefix survives a row update", async () => {
    const { prisma, calls } = recordingPrisma();
    const hold = {
      deps: { prisma, memoryProviders: { resolve: async () => null } },
      run: { id: "run-1", botId: "bot-1", spaceId: "space-1", userId: "user-1", trigger: "user" },
      secrets: [],
    } as unknown as Input[1];
    await expect(
      loadRunRecords({ contextStrategy: "current" } as unknown as Input[0], hold, {
        saved: { pinnedTurnModels: null },
        timing: assemblyTiming(),
      } as unknown as Input[2]),
    ).rejects.toThrow();
    const order = [{ createdAt: "asc" }, { id: "asc" }];
    for (const query of ["connection.findMany", "taughtSkill.findMany"])
      expect(calls.find((call) => call.query === query)?.args).toMatchObject({ orderBy: order });
  });
});

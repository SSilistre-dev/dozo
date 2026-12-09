import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrismaClient } from "@rakazo/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pickLoginEnv } from "../dozo-agent-rpc.js";
import { onPath } from "./dozo-acp-agent-handshake.js";
import {
  CUSTOM_AGENT_PREFIX,
  canAddCustomAgent,
  customAgentDriver,
  customAgentRefusal,
  readCustomAgents,
  removeCustomAgent,
  saveCustomAgent,
} from "./dozo-custom-agents.js";

const agent = { name: "My agent", command: "my-agent", args: ["acp"], envNames: ["MY_API_KEY"] };

describe("a person's own agent", () => {
  it("takes a program name or a full path", () => {
    expect(customAgentRefusal(agent)).toBeUndefined();
    expect(customAgentRefusal({ ...agent, command: "/opt/agents/bin/my-agent" })).toBeUndefined();
  });

  it("refuses any other command", () => {
    for (const command of [
      "bin/my-agent",
      "./my-agent",
      "~/my-agent",
      "my agent",
      "/opt/../bin/sh",
      "/opt//my-agent",
      "my-agent; rm -rf ~",
    ])
      expect(customAgentRefusal({ ...agent, command })).toMatch(/program name/);
  });

  it("refuses a name or an argument that is not one line", () => {
    expect(customAgentRefusal({ ...agent, name: "My\nagent" })).toBeDefined();
    expect(customAgentRefusal({ ...agent, name: "  " })).toBeDefined();
    expect(customAgentRefusal({ ...agent, args: ["acp", "a\u0000b"] })).toMatch(/arguments/);
    expect(customAgentRefusal({ ...agent, args: ["--x\nrm"] })).toMatch(/arguments/);
  });

  it("refuses a variable the agent's environment sets, a repeated one or a bad name", () => {
    expect(customAgentRefusal({ ...agent, envNames: ["PATH"] })).toBe(
      "Dozo sets PATH for the agent itself.",
    );
    expect(customAgentRefusal({ ...agent, envNames: ["A_KEY", "A_KEY"] })).toMatch(/each once/);
    expect(customAgentRefusal({ ...agent, envNames: ["my-key"] })).toMatch(/each once/);
  });
});

describe("the login shell's variables", () => {
  it("reads only the listed ones after the marker, values with = and newlines included", () => {
    const output =
      "profile says __DOZO_ENV__\n__DOZO_ENV__A_KEY=x=y\u0000HOME=/h\u0000B=line\nnext\u0000";
    expect(pickLoginEnv(output, ["A_KEY", "B", "MISSING"])).toEqual({
      A_KEY: "x=y",
      B: "line\nnext",
    });
  });

  it("reads nothing without the marker", () => {
    expect(pickLoginEnv("A_KEY=x\u0000", ["A_KEY"])).toEqual({});
  });
});

type Row = {
  id: string;
  userId: string;
  name: string;
  command: string;
  args: string[];
  envNames: string[];
};
type Connection = { id: string; userId: string; provider: string; secretId: string };

/**
 * The agents table, the connections and their secrets, answering the SQL and queries the module
 * sends; a transaction runs on the same tables.
 */
function tables() {
  const agents: Row[] = [];
  const connections: Connection[] = [];
  const secrets = new Set<string>();
  const sql = (strings: TemplateStringsArray) => strings.join("?");
  const mine = (where: { userId: string; provider: string }) => (row: Connection) =>
    row.userId === where.userId && row.provider === where.provider;
  const prisma = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = sql(strings);
      if (text.includes("count(*)"))
        return [{ count: agents.filter((row) => row.userId === values[0]).length }];
      if (text.includes("FOR UPDATE"))
        return agents.filter((row) => row.id === values[0] && row.userId === values[1]);
      if (text.includes("WHERE id =")) return agents.filter((row) => row.id === values[0]);
      return agents.filter((row) => row.userId === values[0]);
    },
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = sql(strings);
      if (text.includes("INSERT")) {
        const [id, userId, name, command, args, envNames, , limit] = values as [
          string,
          string,
          string,
          string,
          string[],
          string[],
          string,
          number,
        ];
        if (agents.filter((row) => row.userId === userId).length >= limit) return 0;
        agents.push({ id, userId, name, command, args, envNames });
        return 1;
      }
      if (text.includes("UPDATE")) {
        const [name, command, args, envNames, id] = values as [
          string,
          string,
          string[],
          string[],
          string,
        ];
        Object.assign(agents.find((row) => row.id === id)!, { name, command, args, envNames });
        return 1;
      }
      const at = agents.findIndex((row) => row.id === values[0] && row.userId === values[1]);
      if (at >= 0) agents.splice(at, 1);
      return at >= 0 ? 1 : 0;
    },
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(prisma),
    user: { count: async () => 1 },
    userModelCredential: {
      findMany: async ({ where }: { where: { userId: string; provider: string } }) =>
        connections.filter(mine(where)),
      deleteMany: async ({ where }: { where: { userId: string; provider: string } }) => {
        const kept = connections.filter((row) => !mine(where)(row));
        connections.splice(0, connections.length, ...kept);
      },
      count: async ({ where }: { where: { secretId: string; id: { not: string } } }) =>
        connections.filter((row) => row.secretId === where.secretId && row.id !== where.id.not)
          .length,
    },
    userVoiceCredential: { count: async () => 0 },
    secret: {
      deleteMany: async ({ where }: { where: { id: string } }) => secrets.delete(where.id),
    },
  };
  const connect = (id: string, userId = "ada") => {
    connections.push({
      id: `c-${id}`,
      userId,
      provider: `${CUSTOM_AGENT_PREFIX}${id}`,
      secretId: `s-${id}`,
    });
    secrets.add(`s-${id}`);
  };
  const deps = {
    prisma: prisma as unknown as PrismaClient,
    secretStore: { load: async () => "" },
    billingEnabled: false,
  };
  return { agents, connections, secrets, connect, deps };
}

/** The person's own computer, with `my-agent` on their PATH; the full path to it. */
function computer() {
  const bin = mkdtempSync(join(tmpdir(), "dozo-custom-bin-"));
  const program = join(bin, "my-agent");
  writeFileSync(program, "#!/bin/sh\n", { mode: 0o755 });
  vi.stubEnv("HOST_USER_HOME", mkdtempSync(join(tmpdir(), "dozo-custom-home-")));
  vi.stubEnv("HOST_USER_PATH", bin);
  return { bin, program };
}

describe.skipIf(process.platform === "win32")("adding and changing a person's own agent", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("adds an agent that is a program here, by name or full path, trimmed", async () => {
    const { program } = computer();
    const { deps, agents } = tables();
    await saveCustomAgent(deps, "ada", { ...agent, name: " Mine ", command: " my-agent " });
    await saveCustomAgent(deps, "ada", { ...agent, command: program });
    expect(agents.map((row) => [row.userId, row.name, row.command])).toEqual([
      ["ada", "Mine", "my-agent"],
      ["ada", "My agent", program],
    ]);
    expect((await readCustomAgents(deps.prisma, "ada")).map((row) => row.name)).toEqual([
      "Mine",
      "My agent",
    ]);
    expect(await readCustomAgents(deps.prisma, "bob")).toEqual([]);
  });

  it("refuses a command that is not a program here, or one that is not allowed at all", async () => {
    const { bin } = computer();
    const { deps, agents } = tables();
    await expect(
      saveCustomAgent(deps, "ada", { ...agent, command: "other-agent" }),
    ).rejects.toMatchObject({
      code: "custom_agent_invalid",
      message: "other-agent is not a program on this computer.",
    });
    await expect(saveCustomAgent(deps, "ada", { ...agent, command: bin })).rejects.toMatchObject({
      code: "custom_agent_invalid",
    });
    await expect(
      saveCustomAgent(deps, "ada", { ...agent, command: "./my-agent" }),
    ).rejects.toMatchObject({ code: "custom_agent_invalid", message: /program name/ });
    expect(agents).toEqual([]);
  });

  it("adds none on a hosted server or on Windows", async () => {
    computer();
    const { deps, agents } = tables();
    vi.stubEnv("HOST_USER_HOME", undefined);
    await expect(saveCustomAgent(deps, "ada", agent)).rejects.toMatchObject({
      code: "custom_agent_unavailable",
    });
    expect(await canAddCustomAgent(deps, "ada")).toBe(false);
    computer();
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    await expect(saveCustomAgent(deps, "ada", agent)).rejects.toMatchObject({
      code: "custom_agent_unavailable",
    });
    expect(await canAddCustomAgent(deps, "ada")).toBe(false);
    expect(agents).toEqual([]);
  });

  it("adds up to the limit, and says so", async () => {
    computer();
    const { deps, agents } = tables();
    for (let count = 0; count < 8; count += 1) {
      expect(await canAddCustomAgent(deps, "ada")).toBe(true);
      await saveCustomAgent(deps, "ada", agent);
    }
    expect(await canAddCustomAgent(deps, "ada")).toBe(false);
    await expect(saveCustomAgent(deps, "ada", agent)).rejects.toMatchObject({
      code: "custom_agent_invalid",
      message: "You can add up to 8 agents.",
    });
    expect(agents).toHaveLength(8);
    // Another person's count is their own; a missing count reads as none.
    expect(await canAddCustomAgent(deps, "bob")).toBe(true);
    const empty = { ...deps, prisma: { ...deps.prisma, $queryRaw: async () => [] } };
    expect(await canAddCustomAgent(empty as unknown as typeof deps, "ada")).toBe(true);
  });

  it("keeps the connection for a new name, and drops it for a changed program", async () => {
    computer();
    const { deps, agents, connections, secrets, connect } = tables();
    await saveCustomAgent(deps, "ada", agent);
    const { id } = agents[0]!;
    connect(id);
    await saveCustomAgent(deps, "ada", { ...agent, name: "Renamed" }, id);
    expect(agents[0]).toMatchObject({ name: "Renamed", command: "my-agent" });
    expect(connections).toHaveLength(1);
    await saveCustomAgent(deps, "ada", { ...agent, name: "Renamed", args: ["acp", "-v"] }, id);
    expect(agents[0]?.args).toEqual(["acp", "-v"]);
    expect(connections).toEqual([]);
    expect(secrets.size).toBe(0);
  });

  it("changes only an agent of the person's that is still there", async () => {
    computer();
    const { deps, agents } = tables();
    await saveCustomAgent(deps, "ada", agent);
    const { id } = agents[0]!;
    for (const [userId, target] of [
      ["bob", id],
      ["ada", "gone"],
    ] as const)
      await expect(
        saveCustomAgent(deps, userId, { ...agent, name: "Taken" }, target),
      ).rejects.toMatchObject({ kind: "NOT_FOUND" });
    expect(agents[0]?.name).toBe("My agent");
  });

  it("removes an agent with the person's connections to it, and nobody else's", async () => {
    computer();
    const { deps, agents, connections, connect } = tables();
    await saveCustomAgent(deps, "ada", agent);
    const { id } = agents[0]!;
    connect(id);
    await removeCustomAgent(deps, "bob", id);
    expect([agents.length, connections.length]).toEqual([1, 1]);
    await removeCustomAgent(deps, "ada", id);
    expect([agents.length, connections.length]).toEqual([0, 0]);
  });
});

describe.skipIf(process.platform === "win32")("running a person's own agent", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("drives the agent fresh from its row, for its owner only", async () => {
    const { deps, agents } = tables();
    agents.push({ id: "a1", userId: "ada", ...agent });
    const provider = `${CUSTOM_AGENT_PREFIX}a1`;
    expect(await customAgentDriver(deps.prisma, provider, "ada")).toMatchObject({
      provider,
      name: "My agent",
      command: "my-agent",
    });
    expect(await customAgentDriver(deps.prisma, provider)).toBeDefined();
    expect(await customAgentDriver(deps.prisma, provider, "bob")).toBeUndefined();
    expect(await customAgentDriver(deps.prisma, `${CUSTOM_AGENT_PREFIX}gone`)).toBeUndefined();
    expect(await customAgentDriver(deps.prisma, "codex-agent")).toBeUndefined();
  });

  it("refuses to start a row that no longer passes the check", async () => {
    const { deps, agents } = tables();
    agents.push({ id: "a1", userId: "ada", ...agent, command: "./my-agent" });
    await expect(customAgentDriver(deps.prisma, `${CUSTOM_AGENT_PREFIX}a1`)).rejects.toMatchObject({
      code: "custom_agent_invalid",
    });
  });

  it("reads and drives none on Windows", async () => {
    const { deps, agents } = tables();
    agents.push({ id: "a1", userId: "ada", ...agent });
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    expect(await readCustomAgents(deps.prisma, "ada")).toEqual([]);
    expect(await customAgentDriver(deps.prisma, `${CUSTOM_AGENT_PREFIX}a1`)).toBeUndefined();
  });
});

describe.skipIf(process.platform === "win32")("a program at a full path", () => {
  it("is one only when it is an executable file", async () => {
    const folder = mkdtempSync(join(tmpdir(), "dozo-custom-path-"));
    const host = { home: folder };
    writeFileSync(join(folder, "runs"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(join(folder, "plain"), "text\n", { mode: 0o644 });
    mkdirSync(join(folder, "folder"));
    expect(await onPath(join(folder, "runs"), host)).toBe(true);
    for (const name of ["plain", "folder", "missing"])
      expect(await onPath(join(folder, name), host)).toBe(false);
  });
});

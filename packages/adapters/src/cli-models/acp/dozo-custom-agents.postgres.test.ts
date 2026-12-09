import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, createDb } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentModeEnabled, setAgentMode } from "../dozo-agent-modes.js";
import { CUSTOM_AGENT_PREFIX, customAgentDriver, removeCustomAgent } from "./dozo-custom-agents.js";

// Runs against a migrated database only (dozo/docker/postgres-tests.sh). The fork's unit gate has
// no database and skips it.
const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL && process.platform !== "win32"
    ? describe
    : describe.skip;

describePostgres("a person's own agents (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const userId = `custom-agents-${randomUUID()}`;
  const env = { DATA_DIR: "/nonexistent-dozo-data" };

  const add = async () => {
    const id = randomUUID();
    await system.$executeRaw`
      INSERT INTO dozo_custom_agents (id, "userId", name, command, args, "envNames")
      VALUES (${id}, ${userId}, 'Mine', '/opt/mine/bin/agent', ${["acp", "--quiet"]}::text[],
        ${["MY_API_KEY"]}::text[])`;
    return { id, provider: `${CUSTOM_AGENT_PREFIX}${id}` };
  };

  const connect = async (provider: string) => {
    const id = randomUUID();
    await system.secret.create({
      data: { id, userId, kind: "model", ciphertext: "fake-ciphertext" },
    });
    await system.userModelCredential.create({
      data: { id, userId, provider, label: provider, secretId: id },
    });
    await setAgentMode(system, provider, true, id);
    return id;
  };

  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL!);
    system = asSystem(db.prisma);
    await system.user.create({
      data: { id: userId, name: "Ada", email: `${userId}@example.test`, emailVerified: true },
    });
  });

  afterAll(async () => {
    await system.user.deleteMany({ where: { id: userId } });
    await db.pool.end();
  });

  it("reads an agent fresh, for its owner only", async () => {
    const { provider } = await add();
    const driver = await customAgentDriver(system, provider, userId);
    expect(driver).toMatchObject({ provider, name: "Mine", command: "/opt/mine/bin/agent" });
    expect(await customAgentDriver(system, provider, "someone-else")).toBeUndefined();
    expect(
      await customAgentDriver(system, `${CUSTOM_AGENT_PREFIX}${randomUUID()}`),
    ).toBeUndefined();
  });

  it("turns its mode on for a connection, and removing it takes both away", async () => {
    const { id, provider } = await add();
    const credential = await connect(provider);
    expect(await agentModeEnabled(system, provider, env)).toBe(true);
    await removeCustomAgent({ prisma: system, secretStore: { load: async () => "" } }, userId, id);
    expect(await system.userModelCredential.count({ where: { id: credential } })).toBe(0);
    expect(await system.secret.count({ where: { id: credential } })).toBe(0);
    expect(await customAgentDriver(system, provider)).toBeUndefined();
    expect(await agentModeEnabled(system, provider, env)).toBe(false);
  });
});

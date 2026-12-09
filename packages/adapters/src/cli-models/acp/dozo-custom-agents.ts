import { randomUUID } from "node:crypto";
import { isAbsolute, normalize } from "node:path";
import { DOZO_CUSTOM_AGENT_LIMITS, DOZO_ENV_NAME } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { deleteUnreferencedCredentialSecret } from "@rakazo/db";
import type { AgentDriver } from "../dozo-agent.js";
import { CUSTOM_AGENT_PREFIX } from "../dozo-agent-types.js";
import type { CliAccountsDeps } from "../dozo-cli-accounts-state.js";
import { usableHost } from "../dozo-cli-accounts-state.js";
import { acpAgentDriver } from "./dozo-acp-agent.js";
import type { AcpAgentEntry } from "./dozo-acp-agent-handshake.js";
import { onPath } from "./dozo-acp-agent-handshake.js";

// The ACP agents a person adds themselves (migration 20270201120000_dozo_custom_agents), read and
// written with SQL. Only on a server on their own computer that serves only them, where the
// built-in agents run: the program runs as them, with what they can reach, so it is theirs to
// name. It is checked when saved and again at each start, and started without a shell.

type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;

export { CUSTOM_AGENT_PREFIX } from "../dozo-agent-types.js";

export interface CustomAgentInput {
  name: string;
  command: string;
  args: string[];
  envNames: string[];
}

interface CustomAgent extends CustomAgentInput {
  id: string;
  userId: string;
}

const LIMITS = DOZO_CUSTOM_AGENT_LIMITS;
const CONTROL = /\p{Cc}/u;
const PROGRAM_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
/** What the agent's environment already sets (dozo-agent-rpc.ts): never the login shell's. */
const RESERVED_ENV = new Set(["PATH", "HOME", "USER", "LOGNAME", "SHELL"]);

class CustomAgentInvalidError extends ClientError {
  constructor(message: string) {
    super("BAD_REQUEST", message, "custom_agent_invalid");
  }
}

class CustomAgentUnavailableError extends ClientError {
  constructor() {
    super(
      "FORBIDDEN",
      "Your own agents run only on Dozo on your own computer.",
      "custom_agent_unavailable",
    );
  }
}

const customAgentProvider = (id: string) => `${CUSTOM_AGENT_PREFIX}${id}`;

/** Why `input` cannot be an agent, without looking at the computer; undefined when it can. */
export function customAgentRefusal(input: CustomAgentInput): string | undefined {
  const name = input.name.trim();
  if (!name || name.length > LIMITS.name || CONTROL.test(name))
    return `A name has 1 to ${LIMITS.name} characters on one line.`;
  const command = input.command.trim();
  const program =
    PROGRAM_NAME.test(command) ||
    (isAbsolute(command) && normalize(command) === command && !CONTROL.test(command));
  if (!program || command.length > LIMITS.command)
    return "The command is a program name on your PATH or the full path to a program.";
  if (
    input.args.length > LIMITS.args ||
    input.args.some((arg) => arg.length > LIMITS.arg || CONTROL.test(arg))
  )
    return `At most ${LIMITS.args} arguments, each up to ${LIMITS.arg} characters on one line.`;
  const names = input.envNames;
  if (
    names.length > LIMITS.envNames ||
    new Set(names).size !== names.length ||
    names.some((entry) => !DOZO_ENV_NAME.test(entry))
  )
    return `Up to ${LIMITS.envNames} variable names such as MY_API_KEY, each once.`;
  const reserved = names.find((entry) => RESERVED_ENV.has(entry));
  if (reserved) return `Dozo sets ${reserved} for the agent itself.`;
  return undefined;
}

function trimmed(input: CustomAgentInput): CustomAgentInput {
  return { ...input, name: input.name.trim(), command: input.command.trim() };
}

/** The host the person's own agents run on: refused anywhere else. */
async function agentHost(deps: CliAccountsDeps, userId: string) {
  const host = process.platform === "win32" ? undefined : await usableHost(deps, userId);
  if (!host) throw new CustomAgentUnavailableError();
  return host;
}

export async function readCustomAgents(db: Db, userId: string): Promise<CustomAgent[]> {
  if (process.platform === "win32") return [];
  return db.$queryRaw<CustomAgent[]>`
    SELECT id, "userId", name, command, args, "envNames" FROM dozo_custom_agents
    WHERE "userId" = ${userId} ORDER BY "createdAt"`;
}

export function customAgentEntry(agent: CustomAgent): AcpAgentEntry {
  return {
    provider: customAgentProvider(agent.id),
    name: agent.name,
    command: agent.command,
    args: agent.args,
    custom: true,
    envNames: agent.envNames,
  };
}

/**
 * The driver of a person's own agent, read fresh and checked again: none when `provider` is not
 * one, or, with `userId`, not theirs.
 */
export async function customAgentDriver(
  db: Db,
  provider: string,
  userId?: string,
): Promise<AgentDriver | undefined> {
  if (!provider.startsWith(CUSTOM_AGENT_PREFIX) || process.platform === "win32") return undefined;
  const [agent] = await db.$queryRaw<CustomAgent[]>`
    SELECT id, "userId", name, command, args, "envNames" FROM dozo_custom_agents
    WHERE id = ${provider.slice(CUSTOM_AGENT_PREFIX.length)}`;
  if (!agent || (userId !== undefined && agent.userId !== userId)) return undefined;
  const refusal = customAgentRefusal(agent);
  if (refusal) throw new CustomAgentInvalidError(refusal);
  return acpAgentDriver(customAgentEntry(agent));
}

/** Whether the person may add another agent here now. */
export async function canAddCustomAgent(deps: CliAccountsDeps, userId: string): Promise<boolean> {
  if (process.platform === "win32" || !(await usableHost(deps, userId))) return false;
  const [row] = await deps.prisma.$queryRaw<Array<{ count: number }>>`
    SELECT count(*)::int AS count FROM dozo_custom_agents WHERE "userId" = ${userId}`;
  return (row?.count ?? 0) < LIMITS.agents;
}

/**
 * Removes the person's connections to the agent, so the next use asks for their agreement and
 * runs the check again; the mode row goes with them (its foreign key).
 */
async function dropConnections(tx: Prisma.TransactionClient, userId: string, provider: string) {
  const connections = await tx.userModelCredential.findMany({
    where: { userId, provider },
    select: { id: true, secretId: true },
  });
  await tx.userModelCredential.deleteMany({ where: { userId, provider } });
  for (const connection of connections)
    await deleteUnreferencedCredentialSecret(tx, {
      credentialKind: "model",
      credentialId: connection.id,
      secretId: connection.secretId,
    });
}

/**
 * Adds an agent, or changes one of the person's (`id`). A changed program, argument or variable
 * drops its connection; a new name keeps it.
 */
export async function saveCustomAgent(
  deps: CliAccountsDeps,
  userId: string,
  input: CustomAgentInput,
  id?: string,
): Promise<void> {
  const host = await agentHost(deps, userId);
  const agent = trimmed(input);
  const refusal = customAgentRefusal(agent);
  if (refusal) throw new CustomAgentInvalidError(refusal);
  if (!(await onPath(agent.command, host)))
    throw new CustomAgentInvalidError(`${agent.command} is not a program on this computer.`);
  if (!id) {
    const added = await deps.prisma.$executeRaw`
      INSERT INTO dozo_custom_agents (id, "userId", name, command, args, "envNames")
      SELECT ${randomUUID()}, ${userId}, ${agent.name}, ${agent.command}, ${agent.args}::text[],
        ${agent.envNames}::text[]
      WHERE (SELECT count(*) FROM dozo_custom_agents WHERE "userId" = ${userId}) < ${LIMITS.agents}`;
    if (!added) throw new CustomAgentInvalidError(`You can add up to ${LIMITS.agents} agents.`);
    return;
  }
  await deps.prisma.$transaction(async (tx) => {
    const [saved] = await tx.$queryRaw<CustomAgent[]>`
      SELECT command, args, "envNames" FROM dozo_custom_agents
      WHERE id = ${id} AND "userId" = ${userId} FOR UPDATE`;
    if (!saved) throw new ClientError("NOT_FOUND", "This agent is no longer here.");
    const program = (row: CustomAgentInput) =>
      JSON.stringify([row.command, row.args, row.envNames]);
    const changed = program(saved) !== program(agent);
    await tx.$executeRaw`
      UPDATE dozo_custom_agents SET name = ${agent.name}, command = ${agent.command},
        args = ${agent.args}::text[], "envNames" = ${agent.envNames}::text[],
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE id = ${id}`;
    if (changed) await dropConnections(tx, userId, customAgentProvider(id));
  });
}

/** Removes one of the person's agents and their connections to it, anywhere. */
export async function removeCustomAgent(
  deps: CliAccountsDeps,
  userId: string,
  id: string,
): Promise<void> {
  await deps.prisma.$transaction(async (tx) => {
    await dropConnections(tx, userId, customAgentProvider(id));
    await tx.$executeRaw`DELETE FROM dozo_custom_agents WHERE id = ${id} AND "userId" = ${userId}`;
  });
}

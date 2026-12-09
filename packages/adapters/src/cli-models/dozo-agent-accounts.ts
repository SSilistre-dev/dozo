import { mkdir } from "node:fs/promises";
import type { ModelCatalogEntry } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { defaultCatalogModelId } from "../models/model-selection.js";
import { acpAgentDriver } from "./acp/dozo-acp-agent.js";
import { customAgentEntry, readCustomAgents } from "./acp/dozo-custom-agents.js";
import type { AgentDriver } from "./dozo-agent.js";
import { AGENT_OWN_MODEL, agentDataFolder, enabledAgentProviders } from "./dozo-agent.js";
import { agentModeConnections } from "./dozo-agent-modes.js";
import type { LocalCliHost } from "./dozo-cli-driver.js";
import { cliAccountRef, localCliHost } from "./dozo-cli-driver.js";
import { availableAgentDrivers, ownModel } from "./dozo-cli-providers.js";

/** An agent as settings show it: installed or not, and whether it is connected. */
export interface AgentToolView {
  provider: string;
  name: string;
  mode: "agent";
  found: boolean;
  signedIn: null;
  connected: boolean;
  canAdd: false;
  /** Its maker's terms put the person's account at risk; connecting asks them to accept that. */
  termsRisk?: true;
  /** The maker's page to get it from, only while it is not installed here. */
  downloadUrl?: string;
  /** One the person added themselves, as they set it. */
  custom?: { id: string; command: string; args: string[]; envNames: string[] };
}

class AgentConsentError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "Agent mode needs your agreement first.", "agent_consent");
  }
}

class AgentTermsConsentError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "Accept the risk to your account first.", "agent_terms_consent");
  }
}

class AgentUnavailableError extends ClientError {
  constructor(message: string) {
    super("CONFLICT", message, "agent_unavailable");
  }
}

/**
 * Which of the agents the person has connected with its mode on (the setting, or the file kept
 * from before it). A connection with no mode is not one: connecting finishes it.
 */
export async function agentConnected(
  prisma: PrismaClient,
  userId: string,
  providers: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<Set<string>> {
  const rows = await prisma.userModelCredential.findMany({
    where: { userId, provider: { in: providers } },
    select: { provider: true, id: true },
  });
  if (!rows.length) return new Set();
  const byFile = enabledAgentProviders(env);
  const byMode = await agentModeConnections(prisma);
  return new Set(
    rows.filter((row) => byFile.has(row.provider) || byMode.has(row.id)).map((row) => row.provider),
  );
}

/**
 * The agents this computer offers, then the ones the person added, each read fresh: installed,
 * and connected or not.
 */
export async function readAgentTools(
  prisma: PrismaClient,
  userId: string,
  host: LocalCliHost,
): Promise<AgentToolView[]> {
  const own = await readCustomAgents(prisma, userId);
  const agents = [
    ...availableAgentDrivers().map((driver) => ({ driver, custom: undefined })),
    ...own.map((agent) => ({
      driver: acpAgentDriver(customAgentEntry(agent)),
      custom: { id: agent.id, command: agent.command, args: agent.args, envNames: agent.envNames },
    })),
  ];
  if (!agents.length) return [];
  const connected = await agentConnected(
    prisma,
    userId,
    agents.map(({ driver }) => driver.provider),
  );
  return Promise.all(
    agents.map(async ({ driver, custom }) => {
      const found = await driver.installed(host);
      return {
        provider: driver.provider,
        name: driver.name,
        mode: "agent" as const,
        found,
        signedIn: null,
        connected: connected.has(driver.provider),
        canAdd: false as const,
        ...(driver.termsRisk ? { termsRisk: true as const } : {}),
        ...(!found && driver.downloadUrl ? { downloadUrl: driver.downloadUrl } : {}),
        ...(custom ? { custom } : {}),
      };
    }),
  );
}

/**
 * The person's own agents they connected, for their model catalog: the cached catalog of the
 * built-in agents (dozo-cli-providers.ts) cannot hold them, so each request reads them fresh. Each
 * is listed as a built-in agent that chooses its own model is.
 */
export async function customAgentCatalogEntries(
  prisma: PrismaClient,
  userId: string,
): Promise<ModelCatalogEntry[]> {
  if (!localCliHost()) return [];
  const own = await readCustomAgents(prisma, userId);
  if (!own.length) return [];
  const drivers = own.map((agent) => acpAgentDriver(customAgentEntry(agent)));
  const connected = await agentConnected(
    prisma,
    userId,
    drivers.map((driver) => driver.provider),
  );
  return drivers
    .filter((driver) => connected.has(driver.provider))
    .map((driver) => {
      const model = ownModel(driver);
      return {
        provider: driver.provider,
        providerName: `${driver.name} agent`,
        id: model.id,
        recommended: false,
        label: driver.name,
        billing: `Runs ${driver.name} on this computer. Dozo does not pay for model usage.`,
        auth: "api-key" as const,
        subscription: false,
        reasoning: false,
        thinkingLevels: ["off" as const],
        images: false,
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
      };
    });
}

export function agentDriverFor(provider: string): AgentDriver | undefined {
  return availableAgentDrivers().find((driver) => driver.provider === provider);
}

/**
 * The connection that makes `driver` a bot's agent, once the person agreed to what agent mode
 * means and the agent passed its check here: the version Dozo was checked with, its own sign-in,
 * and a working bridge to Dozo's tools. A failed check says why, and nothing is saved.
 */
export async function agentConnection(
  driver: AgentDriver,
  host: LocalCliHost,
  consent: { agent: boolean; terms?: boolean },
  env: NodeJS.ProcessEnv = process.env,
) {
  if (!consent.agent) throw new AgentConsentError();
  // The person accepted, separately, that the agent's maker may close their account for it.
  if (driver.termsRisk && !consent.terms) throw new AgentTermsConsentError();
  const workDir = agentDataFolder(env, "agent-work", "check");
  await mkdir(workDir, { recursive: true, mode: 0o700 });
  const reason = await driver.selfTest(host, workDir);
  if (reason) throw new AgentUnavailableError(reason);
  return {
    provider: driver.provider,
    label: `${driver.name} agent`,
    plaintext: cliAccountRef({ kind: "home" }),
    modelId: driver.modelSource
      ? (defaultCatalogModelId(driver.modelSource) ?? undefined)
      : AGENT_OWN_MODEL,
  };
}

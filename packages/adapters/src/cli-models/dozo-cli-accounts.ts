import { ClientError } from "@rakazo/core";
import { defaultCatalogModelId } from "../models/model-selection.js";
import { customAgentDriver } from "./acp/dozo-custom-agents.js";
import { enabledAgentProviders } from "./dozo-agent.js";
import {
  agentConnected,
  agentConnection,
  agentDriverFor,
  readAgentTools,
} from "./dozo-agent-accounts.js";
import type { CliAccountsDeps, CliToolView } from "./dozo-cli-accounts-state.js";
import {
  connectedAccounts,
  connectedDevices,
  MAX_CLI_ACCOUNTS,
  removeUnusedHomes,
  toolState,
  usableHost,
} from "./dozo-cli-accounts-state.js";
import type { CliAccount, CliModelDriver } from "./dozo-cli-driver.js";
import { cliAccountRef, localCliHost } from "./dozo-cli-driver.js";
import type { CliLoginView } from "./dozo-cli-login.js";
import { cliLoginView, startCliLogin } from "./dozo-cli-login.js";
import { AGENT_DRIVERS, CLI_MODEL_DRIVERS } from "./dozo-cli-providers.js";
import {
  DEVICE_OFFLINE_ERROR,
  deviceAgentConnection,
  readDeviceAgentRows,
} from "./dozo-device-agent.js";

export type { CustomAgentInput } from "./acp/dozo-custom-agents.js";
export {
  CUSTOM_AGENT_PREFIX,
  canAddCustomAgent,
  removeCustomAgent,
  saveCustomAgent,
} from "./acp/dozo-custom-agents.js";
export { customAgentCatalogEntries } from "./dozo-agent-accounts.js";
export { isAgentProvider, saveAgentConnection } from "./dozo-agent-modes.js";
export type { CliAccountsDeps, CliToolView } from "./dozo-cli-accounts-state.js";
export { MAX_CLI_ACCOUNTS } from "./dozo-cli-accounts-state.js";
export { localCliHost } from "./dozo-cli-driver.js";
export { cancelCliLogin, sendCliLoginCode } from "./dozo-cli-login.js";

/**
 * A hosted server's agents: one row for each connected computer of the person that runs one now,
 * named for both. None where no computer runs one.
 */
async function deviceAgentTools(deps: CliAccountsDeps, userId: string): Promise<CliToolView[]> {
  const found = await readDeviceAgentRows(deps, userId);
  const connected = await connectedDevices(
    deps,
    userId,
    AGENT_DRIVERS.map((driver) => driver.provider),
  );
  return found.map((entry) => ({
    provider: entry.provider,
    name: `${entry.name} \u00b7 ${entry.deviceName}`,
    mode: "agent",
    found: true,
    signedIn: null,
    connected: connected.get(entry.provider)?.has(entry.deviceId) ?? false,
    canAdd: false,
    deviceId: entry.deviceId,
  }));
}

/** Each tool, read fresh: what is on the person's PATH and signed in can change at any time. */
export async function readCliTools(deps: CliAccountsDeps, userId: string): Promise<CliToolView[]> {
  const host = await usableHost(deps, userId);
  // Only a hosted server: on the person's own computer the runtime runs no agent on another one.
  if (!host) return localCliHost() ? [] : deviceAgentTools(deps, userId);
  const connected = await connectedAccounts(deps, userId);
  const agents = await readAgentTools(deps.prisma, userId, host);
  const models = await Promise.all(
    CLI_MODEL_DRIVERS.map(async (driver) => {
      const accounts = connected.get(driver.provider) ?? [];
      await removeUnusedHomes(deps, driver, host);
      const state = await toolState(driver, host);
      const login = cliLoginView(userId, driver.provider);
      return {
        provider: driver.provider,
        name: driver.name,
        mode: "model" as const,
        ...state,
        connected: accounts.some((account) => account.kind === "home"),
        canAdd: state.found && accounts.length < MAX_CLI_ACCOUNTS,
        ...(login ? { login } : {}),
      };
    }),
  );
  return [...models, ...agents];
}

export class CliAccountUnavailableError extends ClientError {
  constructor(message: string) {
    super("CONFLICT", message, "cli_account_unavailable");
  }
}

function driverFor(provider: string) {
  return CLI_MODEL_DRIVERS.find((entry) => entry.provider === provider);
}

/** A tool the person may connect here, installed: else a refusal that says why not. */
async function usableTool(deps: CliAccountsDeps, userId: string, provider: string) {
  const driver = driverFor(provider);
  const host = await usableHost(deps, userId);
  if (!driver || !host)
    throw new ClientError("NOT_FOUND", "This tool cannot be used on this server.");
  const state = await toolState(driver, host);
  if (!state.found)
    throw new CliAccountUnavailableError(`${driver.name} is not installed on this computer.`);
  return { driver, host, state };
}

/** What a connection to one of the tool's accounts stores: only which home, never a sign-in. */
export function cliConnection(driver: CliModelDriver, account: CliAccount) {
  return {
    provider: driver.provider,
    label: driver.name,
    plaintext: cliAccountRef(account),
    modelId: defaultCatalogModelId(driver.modelSource) ?? undefined,
  };
}

/**
 * The connection to an agent on one of the person's own computers, on a hosted server: the person
 * agreed in that computer's app, which only offers an agent once they turned it on there.
 */
async function deviceConnection(
  deps: CliAccountsDeps,
  userId: string,
  provider: string,
  deviceId: string,
) {
  if (localCliHost())
    throw new ClientError("NOT_FOUND", "This tool cannot be used on this server.");
  const agent = agentDriverFor(provider);
  if (agent && !enabledAgentProviders().has(provider))
    throw new CliAccountUnavailableError(
      `${agent.name} agent mode is not turned on on this server.`,
    );
  const connection = await deviceAgentConnection(deps, userId, provider, deviceId);
  if (!connection) throw new CliAccountUnavailableError(DEVICE_OFFLINE_ERROR);
  if ((await connectedDevices(deps, userId, [provider])).get(provider)?.has(deviceId))
    throw new CliAccountUnavailableError(`${connection.label} is already connected.`);
  return connection;
}

/**
 * The connection to the person's own sign-in of `provider`, once the tool is there, signed in,
 * and not connected yet. The sign-in stays the tool's own.
 */
export async function cliHomeConnection(
  deps: CliAccountsDeps,
  userId: string,
  provider: string,
  options: { consent?: boolean; termsConsent?: boolean; deviceId?: string } = {},
): Promise<ReturnType<typeof cliConnection>> {
  if (options.deviceId) return deviceConnection(deps, userId, provider, options.deviceId);
  const agent =
    agentDriverFor(provider) ?? (await customAgentDriver(deps.prisma, provider, userId));
  if (agent) {
    const host = await usableHost(deps, userId);
    if (!host) throw new ClientError("NOT_FOUND", "This tool cannot be used on this server.");
    // A connection with no mode (saving it was cut short) is taken over, not refused.
    if ((await agentConnected(deps.prisma, userId, [provider])).has(provider))
      throw new CliAccountUnavailableError(`${agent.name} is already connected.`);
    return agentConnection(agent, host, {
      agent: options.consent === true,
      terms: options.termsConsent === true,
    });
  }
  const { driver, state } = await usableTool(deps, userId, provider);
  if (state.signedIn === false)
    throw new CliAccountUnavailableError(`Sign in to ${driver.name} on this computer first.`);
  const accounts = (await connectedAccounts(deps, userId)).get(provider) ?? [];
  if (accounts.some((account) => account.kind === "home"))
    throw new CliAccountUnavailableError(`${driver.name} is already connected.`);
  return cliConnection(driver, { kind: "home" });
}

/**
 * Starts the sign-in of another account of `provider` in a new home of its own (dozo-cli-login.ts),
 * up to the limit. `save` makes the signed-in account a connection; `changed` signals the person's
 * apps at each step.
 */
export async function startCliAccountLogin(
  deps: CliAccountsDeps,
  userId: string,
  provider: string,
  handlers: {
    save: (connection: ReturnType<typeof cliConnection>) => Promise<void>;
    changed: () => void;
  },
): Promise<CliLoginView> {
  const { driver, host } = await usableTool(deps, userId, provider);
  const accounts = (await connectedAccounts(deps, userId)).get(provider) ?? [];
  if (accounts.length >= MAX_CLI_ACCOUNTS)
    throw new CliAccountUnavailableError(
      `${driver.name} already has ${MAX_CLI_ACCOUNTS} accounts connected.`,
    );
  await removeUnusedHomes(deps, driver, host);
  return startCliLogin({
    driver,
    host,
    userId,
    onSignedIn: (account) => handlers.save(cliConnection(driver, account)),
    onChange: handlers.changed,
  });
}

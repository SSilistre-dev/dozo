// What the CLI accounts read from the server: the tools here, their connections and their homes.
import type { SecretStore } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import { loadStoredModelSecret } from "../models/model-selection.js";
import type { CliAccount, CliModelDriver, LocalCliHost } from "./dozo-cli-driver.js";
import {
  cliAccountOverrides,
  localCliHost,
  parseCliAccountRef,
  probeCli,
} from "./dozo-cli-driver.js";
import { accountHome, accountHomeIds, removeAccountHome } from "./dozo-cli-homes.js";
import type { CliLoginView } from "./dozo-cli-login.js";
import { liveCliLogins } from "./dozo-cli-login.js";
import { CLI_MODEL_DRIVERS } from "./dozo-cli-providers.js";
import { personalCliAccessCheck } from "./personal-access.js";

export type CliAccountsDeps = {
  prisma: PrismaClient;
  secretStore: Pick<SecretStore, "load">;
  billingEnabled?: boolean;
};

/** How many accounts of one tool a person may connect, their own sign-in included. */
export const MAX_CLI_ACCOUNTS = 5;

/** A tool as settings show it: whether it is installed here, signed in, and already connected. */
export interface CliToolView {
  provider: string;
  name: string;
  /** A model the bot talks through, or an agent that runs the bot's whole turn. */
  mode: "model" | "agent";
  found: boolean;
  /** Whether the person's own sign-in is there; null when the tool would not say. */
  signedIn: boolean | null;
  /** A connection already uses the person's own sign-in. */
  connected: boolean;
  /** Another account may still be added. */
  canAdd: boolean;
  /** A sign-in of another account in progress, or one that did not finish. */
  login?: CliLoginView;
  /** An agent whose maker's terms put the person's account at risk (dozo-agent-accounts.ts). */
  termsRisk?: true;
  /** The maker's page to get an agent from, only while it is not installed here. */
  downloadUrl?: string;
  /** The paired computer an agent runs on; set only on a hosted server's rows. */
  deviceId?: string;
  /** An agent the person added themselves, as they set it (acp/dozo-custom-agents.ts). */
  custom?: { id: string; command: string; args: string[]; envNames: string[] };
}

/**
 * The tools that may run as models here: none on a server that is not on the person's own
 * computer, or that bills for models or serves more than one person, and none for anyone but
 * that person.
 */
export async function usableHost(deps: CliAccountsDeps, userId: string) {
  const host = localCliHost();
  if (!host || (await personalCliAccessCheck(deps)())) return undefined;
  const thePerson = await runAsSystem("check that the CLI tools' person is asking", () =>
    deps.prisma.user.count({
      where: {
        id: userId,
        deactivatedAt: null,
        members: { some: { spaceMemberships: { some: {} } } },
      },
    }),
  );
  return thePerson ? host : undefined;
}

/** The accounts each tool's connections use, by provider. */
export async function connectedAccounts(
  deps: CliAccountsDeps,
  userId: string,
): Promise<Map<string, CliAccount[]>> {
  const rows = await deps.prisma.userModelCredential.findMany({
    where: { userId, provider: { in: CLI_MODEL_DRIVERS.map((driver) => driver.provider) } },
    select: { provider: true, secretId: true },
  });
  const accounts = new Map<string, CliAccount[]>();
  for (const row of rows) {
    const secret = await loadStoredModelSecret(deps.prisma, deps.secretStore, userId, row.secretId);
    const account = secret.status === "loaded" ? parseCliAccountRef(secret.plaintext) : undefined;
    if (account) accounts.set(row.provider, [...(accounts.get(row.provider) ?? []), account]);
  }
  return accounts;
}

export async function toolState(driver: CliModelDriver, host: LocalCliHost) {
  const overrides = cliAccountOverrides(driver, host, undefined);
  const version = await probeCli(driver, driver.args.version, overrides);
  if (version.missing) return { found: false, signedIn: null };
  const status = await probeCli(driver, driver.args.status, overrides);
  return { found: true, signedIn: driver.signedIn(status.stdout) ?? null };
}

/** The added homes any connection on this server uses, whoever holds it. */
async function homesInUse(deps: CliAccountsDeps, provider: string): Promise<Set<string>> {
  return runAsSystem("find the CLI account homes connections use", async () => {
    const rows = await deps.prisma.userModelCredential.findMany({
      where: { provider },
      select: { userId: true, secretId: true },
    });
    const ids = new Set<string>();
    for (const row of rows) {
      const secret = await loadStoredModelSecret(
        deps.prisma,
        deps.secretStore,
        row.userId,
        row.secretId,
      );
      const account = secret.status === "loaded" ? parseCliAccountRef(secret.plaintext) : undefined;
      if (account?.kind === "added") ids.add(account.id);
    }
    return ids;
  });
}

/**
 * Removes the homes no connection uses any more (one disconnected in settings, or a sign-in the
 * server stopped in the middle of), except those still signing in: the tool signs each out first,
 * so it also forgets what it kept outside the folder. Sign-ins are read before connections, so one
 * that finishes in between is in one of the two.
 */
export async function removeUnusedHomes(
  deps: CliAccountsDeps,
  driver: CliModelDriver,
  host: LocalCliHost,
) {
  const live = liveCliLogins(driver.provider);
  const kept = await homesInUse(deps, driver.provider);
  for (const id of await accountHomeIds(driver.provider)) {
    if (kept.has(id) || live.has(id)) continue;
    const folder = await accountHome(driver.provider, id);
    if (folder)
      await probeCli(driver, driver.args.logout, cliAccountOverrides(driver, host, folder));
    await removeAccountHome(driver.provider, id);
  }
}

/** The computers the person's agent connections name, by agent. */
export async function connectedDevices(
  deps: CliAccountsDeps,
  userId: string,
  providers: string[],
): Promise<Map<string, Set<string>>> {
  const rows = await deps.prisma.userModelCredential.findMany({
    where: { userId, provider: { in: providers } },
    select: { provider: true, secretId: true },
  });
  const devices = new Map<string, Set<string>>();
  for (const row of rows) {
    const secret = await loadStoredModelSecret(deps.prisma, deps.secretStore, userId, row.secretId);
    const account = secret.status === "loaded" ? parseCliAccountRef(secret.plaintext) : undefined;
    if (account?.kind === "device")
      devices.set(row.provider, (devices.get(row.provider) ?? new Set()).add(account.deviceId));
  }
  return devices;
}

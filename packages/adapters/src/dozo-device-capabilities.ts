import type { PrismaClient } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { ACP_AGENTS } from "./cli-models/acp/dozo-acp-catalog.js";
import { CODEX_AGENT_PROVIDER_ID } from "./cli-models/codex/dozo-codex-agent.js";
import { enabledAgentProviders } from "./cli-models/dozo-agent.js";
import type { UserDevice } from "./computers/host/user-device-protocol.js";
import { BROWSER_SIGN_IN_TOOL } from "./dozo-browser-sign-in.tool-definition.js";
import { isPhonePlatform } from "./dozo-phone-protocol.js";

/**
 * Sent by a paired computer when it connects: what it can do, comma-separated. A computer that
 * sends nothing (the desktop app before this header) runs commands only.
 */
export const DEVICE_CAPABILITIES_HEADER = "x-dozo-device-capabilities";

/** What a paired computer or phone can declare. Anything else it sends is ignored. */
export const DEVICE_CAPABILITIES = [
  "shell",
  "screen",
  "browser",
  "calendar",
  "contacts",
  "location",
  "reminders",
  "calendar-write",
  "reminders-write",
  /** Logins whose values stay in a password manager on the computer (dozo-device-login.ts). */
  "passwords",
  /** Its agents put their permission questions to the chat (`askInChat`); never a tool. */
  "agent-ask",
] as const;
export type DeviceCapability = (typeof DEVICE_CAPABILITIES)[number];
/**
 * What a phone may offer: nothing a computer does, whatever it declares. Reading and writing are
 * switches of their own: a phone that reads the calendar adds nothing to it unless it says so.
 */
const PHONE_CAPABILITIES: readonly DeviceCapability[] = [
  "calendar",
  "contacts",
  "location",
  "reminders",
  "calendar-write",
  "reminders-write",
];
/** Capabilities only an iPhone has: Android has no system reminders store, whatever it declares. */
const IOS_ONLY_CAPABILITIES: readonly DeviceCapability[] = ["reminders", "reminders-write"];
const COMPUTER_CAPABILITIES: readonly DeviceCapability[] = [
  "shell",
  "screen",
  "browser",
  "passwords",
];

/** A connected computer, with what it declared; undefined when it did not come through the hub. */
export type DeclaredUserDevice = UserDevice & { capabilities?: readonly DeviceCapability[] };

/**
 * A computer whose app runs this agent there (`dozo-agent-device-protocol.ts`): declared only once
 * the agent was found, its version checked and the person turned it on in the app itself.
 */
export type AgentCapability = `agent:${string}`;
/** The agents a computer may declare, as agent mode's drivers name them (dozo-cli-providers.ts). */
export function deviceAgentIds(): string[] {
  return [CODEX_AGENT_PROVIDER_ID, ...ACP_AGENTS.map((entry) => entry.provider)];
}

/**
 * The declared capabilities in a header value, known ones only, each once; null when absent. The
 * agents come after the rest, in the order of `deviceAgentIds`.
 */
export function parseDeviceCapabilities(
  header: string | string[] | undefined,
): Array<DeviceCapability | AgentCapability> | null {
  if (header === undefined) return null;
  const words = (Array.isArray(header) ? header.join(",") : header)
    .split(",")
    .map((word) => word.trim().toLowerCase());
  const agents = deviceAgentIds().map((id): AgentCapability => `agent:${id}`);
  return [
    ...DEVICE_CAPABILITIES.filter((capability) => words.includes(capability)),
    ...agents.filter((capability) => words.includes(capability)),
  ];
}

/**
 * Saves what a device declared on this connection; null (it declared nothing) forgets it. Each
 * capability's moment of being turned on is kept beside it: set when it appears in a declaration
 * it was missing from, kept while it stays, and dropped when it goes, so turning a phone's switch
 * off and on again starts its consent over (`readCapabilitySince`). One statement, so a
 * declaration and its moments never part.
 */
export async function recordDeviceCapabilities(
  prisma: PrismaClient,
  deviceId: string,
  capabilities: readonly (DeviceCapability | AgentCapability)[] | null,
): Promise<void> {
  const declared = [...(capabilities ?? [])];
  await runAsSystem("record a user device's capabilities", () =>
    capabilities
      ? prisma.$executeRaw`
          WITH gone AS (
            DELETE FROM dozo_device_capability_since
            WHERE "deviceId" = ${deviceId} AND NOT (capability = ANY(${declared}::text[]))
          ), came AS (
            INSERT INTO dozo_device_capability_since ("deviceId", capability)
            SELECT ${deviceId}, unnest(${declared}::text[])
            ON CONFLICT ("deviceId", capability) DO NOTHING
          )
          INSERT INTO dozo_device_capabilities ("deviceId", capabilities)
          VALUES (${deviceId}, ${declared}::text[])
          ON CONFLICT ("deviceId") DO UPDATE SET capabilities = EXCLUDED.capabilities`
      : prisma.$executeRaw`
          WITH gone AS (
            DELETE FROM dozo_device_capability_since WHERE "deviceId" = ${deviceId}
          )
          DELETE FROM dozo_device_capabilities WHERE "deviceId" = ${deviceId}`,
  );
}

/**
 * When a device's capability was last turned on, as this server recorded it; null only until the
 * device next declares it (the pairing is then the moment). The table was added without a
 * backfill, so a phone paired before it records each kind as turned on at its first connection
 * after that deploy: a bot's earlier reads no longer count, and its next read of each kind asks.
 */
export async function readCapabilitySince(
  prisma: PrismaClient,
  deviceId: string,
  capability: DeviceCapability,
): Promise<Date | null> {
  const rows = await runAsSystem(
    "read when a user device's capability was turned on",
    () =>
      prisma.$queryRaw<{ since: Date }[]>`
      SELECT since AT TIME ZONE 'UTC' AS since FROM dozo_device_capability_since
      WHERE "deviceId" = ${deviceId} AND capability = ${capability}`,
  );
  return rows[0]?.since ?? null;
}

/**
 * What a device declared when it last connected, of what its kind may offer. A computer that
 * declared nothing runs commands only; a phone that declared nothing offers nothing.
 */
export async function readDeviceCapabilities(
  prisma: PrismaClient,
  deviceId: string,
  platform = "",
): Promise<DeviceCapability[]> {
  const rows = await runAsSystem(
    "read a user device's capabilities",
    () =>
      prisma.$queryRaw<{ capabilities: string[] }[]>`
      SELECT capabilities FROM dozo_device_capabilities WHERE "deviceId" = ${deviceId}`,
  );
  const declared = rows[0]?.capabilities;
  const phone = isPhonePlatform(platform);
  if (!declared) return phone ? [] : ["shell"];
  const allowed = phone ? PHONE_CAPABILITIES : COMPUTER_CAPABILITIES;
  return allowed.filter(
    (value) =>
      declared.includes(value) && (platform === "ios" || !IOS_ONLY_CAPABILITIES.includes(value)),
  );
}

/**
 * The agents a computer declared on its last connection (`agent:<id>`), only ones this server
 * knows. A computer that declared none, or that never declared, runs no agent.
 */
export async function readDeviceAgents(
  prisma: PrismaClient,
  deviceId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  const declared = await declaredByComputer(prisma, deviceId);
  // Only the agents this server turned on (the file in its data folder, one provider per line).
  const on = enabledAgentProviders(env);
  return deviceAgentIds().filter((id) => on.has(id) && declared.includes(`agent:${id}`));
}

/** Whether a computer's agents put their permission questions to the chat (`agent-ask`). */
export async function readDeviceAsksInChat(prisma: PrismaClient, deviceId: string) {
  return (await declaredByComputer(prisma, deviceId)).includes("agent-ask");
}

/** Every word a computer declared on its last connection, as stored. */
async function declaredByComputer(prisma: PrismaClient, deviceId: string): Promise<string[]> {
  const rows = await runAsSystem(
    "read what a user device declared",
    () =>
      prisma.$queryRaw<{ capabilities: string[] }[]>`
      SELECT capabilities FROM dozo_device_capabilities WHERE "deviceId" = ${deviceId}`,
  );
  return rows[0]?.capabilities ?? [];
}

/**
 * Which of the user's own computer tools a run is offered on this computer. A computer from the
 * hub is held to what it declared. One that did not come through it (the desktop server's own
 * computer, a test emulator) declares nothing: commands as upstream has them, and no screen, which
 * no app the fork ships can answer.
 */
export function deviceOffers(device: DeclaredUserDevice): {
  shell: boolean;
  screen: boolean;
  browser: boolean;
} {
  // A phone is not a computer: none of the computer's tools go to it.
  if (isPhonePlatform(device.platform)) return { shell: false, screen: false, browser: false };
  if (!device.capabilities) return { shell: !device.screenOnly, screen: false, browser: false };
  return {
    shell: device.capabilities.includes("shell"),
    screen: device.capabilities.includes("screen"),
    // A browser of the bot's own there (dozo-user-browser.ts).
    browser: device.capabilities.includes("browser"),
  };
}

/**
 * What a paired computer in the list offers a run, by what it declared when it last connected, so
 * the tools stay the same while it is offline. The desktop server's own computer (screen only) is
 * not from the hub and declares nothing. A declaration that cannot be read counts as none.
 */
export async function pairedComputerOffers(
  prisma: PrismaClient,
  computer: { deviceId: string; name: string; platform?: string; screenOnly?: boolean },
): Promise<{ shell: boolean; screen: boolean; browser: boolean }> {
  const device = {
    deviceId: computer.deviceId,
    name: computer.name,
    platform: computer.platform ?? "",
  };
  if (computer.screenOnly) return deviceOffers({ ...device, screenOnly: true });
  const capabilities = await bestEffort(
    "read a paired computer's capabilities",
    readDeviceCapabilities(prisma, computer.deviceId, device.platform),
  );
  return deviceOffers({ ...device, ...(capabilities ? { capabilities } : {}) });
}

/** Whether a computer from the hub declared that it fills linked logins from its password manager. */
export function deviceHasPasswords(device: DeclaredUserDevice): boolean {
  return !isPhonePlatform(device.platform) && Boolean(device.capabilities?.includes("passwords"));
}

/**
 * When the computer has a browser, the run is offered the page tools for it and the sign-in: they
 * leave the run's turned-off tools (where a run without a computer of its own, or every run for the
 * sign-in, put them), unless the bot itself turned them off.
 */
export function offerUserBrowser(
  disabled: Set<string>,
  botDisabled: readonly string[] | null | undefined,
): boolean {
  for (const name of [...USER_BROWSER_TOOLS, BROWSER_SIGN_IN_TOOL])
    if (!botDisabled?.includes(name)) disabled.delete(name);
  return USER_BROWSER_TOOLS.some((name) => !disabled.has(name));
}

const USER_BROWSER_TOOLS = ["browser_navigate", "browser_snapshot", "browser_act"];

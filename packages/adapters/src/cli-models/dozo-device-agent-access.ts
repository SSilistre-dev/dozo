import type { UserDeviceSummary } from "@rakazo/contracts";
import { PAIRED_DEVICE_KIND } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import type { UserDeviceGateway } from "../computers/host/user-device-protocol.js";
import {
  deviceAgentIds,
  readDeviceAgents,
  readDeviceAsksInChat,
} from "../dozo-device-capabilities.js";
import { PHONE_PLATFORMS } from "../dozo-phone-protocol.js";
import { STALE_AFTER_MS } from "../dozo-user-device-gateway.js";
import { defaultCatalogModelId } from "../models/model-selection.js";
import type { AgentDriver } from "./dozo-agent.js";
import { AGENT_OWN_MODEL, AGENT_RECONNECT_ERROR } from "./dozo-agent.js";
import { cliAccountRef } from "./dozo-cli-driver.js";
import { AGENT_DRIVERS } from "./dozo-cli-providers.js";

// Which of the person's computers and agents a run may use, and the settings rows that offer them
// (dozo-device-agent.ts).

export const DEVICE_OFFLINE_ERROR = "Your computer is offline.";

/** What a run needs of the user's devices: the request stream to one of them. */
export type DeviceAgentGateway = Pick<UserDeviceGateway, "request">;

export interface DeviceAgentDeps {
  prisma: PrismaClient;
  userDevices?: DeviceAgentGateway;
}

/** What a run needs too: the refusal of a run the person did not start (`ownRun`), else undefined. */
export interface DeviceAgentRunDeps extends DeviceAgentDeps {
  runAllowed: (runId: string) => Promise<string | undefined>;
}

export const isAgentProvider = (provider: string) => deviceAgentIds().includes(provider);
/** The driver of a provider `isAgentProvider` accepted: the two lists are one. */
export const driverFor = (provider: string): AgentDriver =>
  AGENT_DRIVERS.find((driver) => driver.provider === provider)!;

const PHONES = [...PHONE_PLATFORMS];

/**
 * The person's paired computers with whether each is connected now, as the user-device gateway's
 * `list` reads them, straight from the database and without a gateway: not revoked, a phone is not
 * a computer, and a connection counts while its heartbeat is recent.
 */
async function pairedComputers(prisma: PrismaClient, userId: string): Promise<UserDeviceSummary[]> {
  const devices = await runAsSystem("list a user's computers", () =>
    prisma.userDevice.findMany({
      where: {
        userId,
        revokedAt: null,
        kind: PAIRED_DEVICE_KIND.computer,
        platform: { notIn: PHONES },
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        connections: {
          where: { heartbeatAt: { gt: new Date(Date.now() - STALE_AFTER_MS) } },
          select: { deviceId: true },
        },
      },
    }),
  );
  return devices.map((device) => ({
    deviceId: device.id,
    name: device.name,
    connected: device.connections.length > 0,
  }));
}

export type DeviceAgentAccess =
  /** `askInChat`: the computer's app puts the agent's questions to the chat (`agent-ask`). */
  | { ok: true; userId: string; askInChat: boolean }
  | { ok: false; refusal: string; offline?: undefined }
  | { ok: false; refusal: string; offline: true; userId: string };

/**
 * Who may run an agent turn on a computer: the run is the person's own (`ownRun`), the connection
 * is theirs, and the computer is theirs, connected and says it runs this agent now. The first
 * two refuse for good; the last says the computer is offline, which a backup model may answer.
 * Not the billing and two-people refusals of `personalCliAccessCheck`: the sign-in and the
 * subscription are on the person's computer, not on this server.
 */
export function deviceAgentAccessCheck(deps: DeviceAgentRunDeps) {
  return async (target: {
    runId: string;
    provider: string;
    deviceId: string;
    connectionId?: string;
  }): Promise<DeviceAgentAccess> => {
    const own = await deps.runAllowed(target.runId);
    if (own) return { ok: false, refusal: own };
    const run = await runAsSystem("find who runs an agent turn on a computer", () =>
      deps.prisma.run.findUnique({
        where: { id: target.runId },
        select: { userId: true },
      }),
    );
    if (!run) return { ok: false, refusal: AGENT_RECONNECT_ERROR };
    const connection = await runAsSystem("check the owner of an agent connection", () =>
      deps.prisma.userModelCredential.findFirst({
        where: {
          userId: run.userId,
          ...(target.connectionId ? { id: target.connectionId } : { provider: target.provider }),
        },
        select: { id: true },
      }),
    );
    if (!connection) return { ok: false, refusal: AGENT_RECONNECT_ERROR };
    const computer = (await pairedComputers(deps.prisma, run.userId)).find(
      (device) => device.deviceId === target.deviceId,
    );
    // Someone else's computer, or one removed since: not this connection's to use.
    if (!computer) return { ok: false, refusal: AGENT_RECONNECT_ERROR };
    if (
      !computer.connected ||
      !(await readDeviceAgents(deps.prisma, target.deviceId)).includes(target.provider)
    )
      return { ok: false, refusal: DEVICE_OFFLINE_ERROR, offline: true, userId: run.userId };
    return {
      ok: true,
      userId: run.userId,
      askInChat: await readDeviceAsksInChat(deps.prisma, target.deviceId),
    };
  };
}

/** The settings row of an agent on one of the person's computers. */
export interface DeviceAgentRow {
  provider: string;
  name: string;
  deviceId: string;
  deviceName: string;
}

/**
 * The agents the person's connected computers run now, one per computer: what Settings offers to
 * connect on a hosted server, which has no agent of its own.
 */
export async function readDeviceAgentRows(
  deps: DeviceAgentDeps,
  userId: string,
): Promise<DeviceAgentRow[]> {
  const rows: DeviceAgentRow[] = [];
  for (const device of await pairedComputers(deps.prisma, userId)) {
    if (!device.connected) continue;
    for (const provider of await readDeviceAgents(deps.prisma, device.deviceId)) {
      rows.push({
        provider,
        name: driverFor(provider).name,
        deviceId: device.deviceId,
        deviceName: device.name,
      });
    }
  }
  return rows;
}

/**
 * The connection that makes an agent on one of the person's computers a bot's agent: its name is
 * the agent's and the computer's, and what it stores only names the computer. Refused unless that
 * computer is the person's, connected, and runs the agent now.
 */
export async function deviceAgentConnection(
  deps: DeviceAgentDeps,
  userId: string,
  provider: string,
  deviceId: string,
) {
  const row = (await readDeviceAgentRows(deps, userId)).find(
    (entry) => entry.provider === provider && entry.deviceId === deviceId,
  );
  if (!row) return undefined;
  const driver = driverFor(provider);
  return {
    provider,
    label: `${row.name} · ${row.deviceName}`,
    plaintext: cliAccountRef({ kind: "device", deviceId }),
    modelId: driver.modelSource
      ? (defaultCatalogModelId(driver.modelSource) ?? undefined)
      : AGENT_OWN_MODEL,
  };
}

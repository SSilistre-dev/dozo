import { screenPorts } from "@rakazo/core/node/desktop-runtime";
import { isPreviewablePort } from "@rakazo/core/node/dozo-port-preview";
import type Docker from "dockerode";
import type { Context } from "hono";
import { COMPUTER_CONTROL_PORT, computerNetworkNameFor } from "./computer-spec.js";
import { runContainerCommand } from "./exec.js";
import { ComputerIdentityError, managedContainer } from "./identity.js";
import { rejoinComputerNetwork } from "./networks.js";
import { logRequestFailure } from "./request-failures.js";
import { computerScreens } from "./screens.js";

/**
 * Where a bot's port preview reaches its computer. Only ever looks: it never starts, resumes or
 * keeps a computer up, and publishes no port. `open` gives the computer's address on its bot's own
 * network; `loopback` means the server listens on 127.0.0.1 only, which nothing outside reaches.
 */
export type PortTargetAnswer =
  | { state: "open"; hostname: string }
  | { state: "loopback" | "closed" | "stopped" | "reserved" | "unavailable" };

const LISTEN = "0A";
const READ_TIMEOUT_MS = 5_000;
/** Far past any real socket table; the computer is untrusted, so what it prints is capped. */
export const MAX_PROC_NET_BYTES = 4 * 1024 * 1024;
/** By absolute path, so nothing the bot put on its PATH answers instead. */
export const PROC_NET_COMMAND = [
  "/usr/bin/head",
  "-q",
  "-c",
  String(MAX_PROC_NET_BYTES),
  "/proc/net/tcp",
  "/proc/net/tcp6",
];

/**
 * The computer's own listeners a preview never reaches: its control server, its screen and the
 * browser debugger of each screen it has now. Debuggers listen on 127.0.0.1 only, which a preview
 * refuses anyway; naming them keeps the answer plain.
 */
export function reservedPorts(screenIndexes: Iterable<number> = []): Set<number> {
  const ports = new Set([
    COMPUTER_CONTROL_PORT,
    Number(screenPorts(0).viewPort),
    screenPorts(0).debugPort,
  ]);
  for (const index of screenIndexes) ports.add(screenPorts(index).debugPort);
  return ports;
}

function isLoopbackHex(address: string) {
  // IPv4 is one little-endian word, so 127.x.x.x ends in 7F; IPv6 is four of them.
  if (address.length === 8) return address.endsWith("7F");
  const words = [0, 8, 16, 24].map((at) => address.slice(at, at + 8));
  if (words.slice(0, 3).every((word) => word === "00000000")) return words[3] === "01000000";
  return words[0] === "00000000" && words[1] === "00000000" && words[2] === "FFFF0000"
    ? words[3]!.endsWith("7F")
    : false;
}

/** How the computer listens on a port, read from `/proc/net/tcp` and `tcp6`. */
export function listening(procNet: string, port: number): "open" | "loopback" | "closed" {
  let loopback = false;
  for (const line of procNet.split("\n")) {
    const [, local, , state] = line.trim().split(/\s+/);
    const [address, hexPort] = local?.split(":") ?? [];
    if (state !== LISTEN || !address || !hexPort || Number.parseInt(hexPort, 16) !== port) continue;
    if (!isLoopbackHex(address.toUpperCase())) return "open";
    loopback = true;
  }
  return loopback ? "loopback" : "closed";
}

export interface PortTargetDeps {
  inspect: (
    id: string,
    botId?: string,
    spaceId?: string,
  ) => Promise<{
    container: Docker.Container;
    info: Docker.ContainerInspectInfo;
  }>;
  readProcNet: (container: Docker.Container) => Promise<string>;
  joinPeers: (info: Docker.ContainerInspectInfo) => Promise<void>;
  reserved: (id: string) => Set<number>;
}

const defaultDeps: PortTargetDeps = {
  inspect: managedContainer,
  readProcNet: async (container) => {
    const result = await runContainerCommand(container, PROC_NET_COMMAND, {
      timeoutMs: READ_TIMEOUT_MS,
    });
    return result.stdout.slice(0, MAX_PROC_NET_BYTES);
  },
  // The web container reaches the computer on its bot's network; a recreated one rejoins here.
  joinPeers: rejoinComputerNetwork,
  reserved: (id) =>
    reservedPorts([...(computerScreens.get(id)?.values() ?? [])].map((slot) => slot.index)),
};

export async function portTarget(
  id: string,
  identity: { botId?: string; spaceId?: string },
  port: number,
  deps: PortTargetDeps = defaultDeps,
): Promise<PortTargetAnswer> {
  if (!isPreviewablePort(port) || deps.reserved(id).has(port)) return { state: "reserved" };
  const { container, info } = await deps.inspect(id, identity.botId, identity.spaceId);
  if (!info.State?.Running) return { state: "stopped" };
  const network = computerNetworkNameFor(identity.botId!);
  const hostname = info.NetworkSettings?.Networks?.[network]?.IPAddress;
  if (info.HostConfig?.NetworkMode !== network || !hostname) return { state: "unavailable" };
  const state = listening(await deps.readProcNet(container), port);
  if (state !== "open") return { state };
  await deps.joinPeers(info);
  return { state, hostname };
}

/** `GET /computers/:id/dozo-port-target?port=N`, for the bot and Space in the identity headers. */
export function portTargetRoute(deps: PortTargetDeps = defaultDeps) {
  return async (c: Context) => {
    const portText = c.req.query("port") ?? "";
    const port = /^\d{1,5}$/.test(portText) ? Number(portText) : Number.NaN;
    try {
      const answer = await portTarget(
        c.req.param("id")!,
        { botId: c.req.header("x-rakazo-bot-id"), spaceId: c.req.header("x-rakazo-space-id") },
        port,
        deps,
      );
      return c.json(answer, answer.state === "reserved" ? 400 : 200);
    } catch (error) {
      // A container of another bot, or none, is the same answer as a missing one.
      if (
        error instanceof ComputerIdentityError ||
        (error as { statusCode?: number })?.statusCode === 404
      )
        return c.json({ state: "stopped" }, 404);
      logRequestFailure(error);
      return c.json({ state: "unavailable" }, 500);
    }
  };
}

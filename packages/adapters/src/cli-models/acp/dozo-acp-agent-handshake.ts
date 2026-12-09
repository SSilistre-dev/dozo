import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import type { AgentStart } from "../dozo-agent.js";
import type { AgentProcess } from "../dozo-agent-rpc.js";
import { RpcError } from "../dozo-agent-rpc.js";
import type { LocalCliHost } from "../dozo-cli-driver.js";

// The agent entry and the start of an ACP agent: version check, sign-in, a session with the tools.

/**
 * An agent driven through the Agent Client Protocol (agentclientprotocol.com, protocol version 1):
 * JSON-RPC, a message per line on the agent's stdio. Dozo offers the agent no file or terminal
 * methods of its own: the agent uses its own tools and asks before what it asks about, and Dozo's
 * tools reach it as an MCP server. A version is driven only once checked (`versions`).
 */
export interface AcpAgentEntry {
  provider: string;
  name: string;
  command: string;
  args: readonly string[];
  /** The agent versions (its `agentInfo.version`) this was checked with; none yet: refused. */
  versions?: { min: readonly number[]; below: readonly number[] };
  /** The sign-in step the agent documents for a client without a terminal, if it needs one. */
  authenticate?: (methods: readonly { id?: unknown }[]) => Record<string, unknown> | undefined;
  termsRisk?: true;
  /** The maker's own page to get the agent from: fixed and https. */
  downloadUrl?: string;
  /**
   * An agent the person added themselves (dozo-custom-agents.ts): no version of it was checked
   * with Dozo, so only the protocol is; they vouch for their own program.
   */
  custom?: true;
  /** Variables from the person's login shell the agent gets on top of its own environment. */
  envNames?: readonly string[];
}

const PROTOCOL_VERSION = 1;
const MCP_SERVER = "dozo";

export const ACP_SIGNED_OUT = (name: string) =>
  `${name} on this computer is not signed in. Sign in to it once in a terminal, then try again.`;
export const ACP_UNCHECKED = (name: string) =>
  `This ${name} version has not been checked with Dozo yet.`;

function inRange(version: unknown, range: AcpAgentEntry["versions"]): boolean {
  if (!range || typeof version !== "string") return false;
  const found = /(\d+)\.(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number);
  if (!found) return false;
  const compare = (limit: readonly number[]) => {
    for (let index = 0; index < 3; index += 1)
      if (found[index] !== limit[index]) return found[index]! - (limit[index] ?? 0);
    return 0;
  };
  return compare(range.min) >= 0 && compare(range.below) < 0;
}

/**
 * Whether `command` is an executable file on the person's PATH, or at the full path a person's own
 * agent names, found without running it.
 */
export async function onPath(command: string, host: LocalCliHost): Promise<boolean> {
  if (isAbsolute(command)) {
    try {
      if (!(await stat(command)).isFile()) return false;
      await access(command, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }
  for (const folder of (host.path ?? "").split(delimiter).filter(Boolean)) {
    try {
      await access(join(folder, command), constants.X_OK);
      return true;
    } catch {
      // Not in this folder.
    }
  }
  return false;
}

/** What `initialize` tells: whether this is a version and protocol Dozo can drive. */
export async function initialize(agent: AgentProcess, entry: AcpAgentEntry) {
  const answer = await agent.request<{
    protocolVersion?: unknown;
    agentInfo?: { version?: unknown };
    authMethods?: { id?: unknown }[];
  }>("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "dozo", title: "Dozo", version: "1" },
  });
  if (
    answer.protocolVersion !== PROTOCOL_VERSION ||
    (!entry.custom && !inRange(answer.agentInfo?.version, entry.versions))
  )
    throw new UncheckedAgent(
      entry.custom ? `${entry.name} does not speak ACP version 1.` : ACP_UNCHECKED(entry.name),
    );
  const step = entry.authenticate?.(answer.authMethods ?? []);
  if (step) await agent.request("authenticate", step);
}

export class UncheckedAgent extends Error {}

/** A session with Dozo's tools as an MCP server; a refused sign-in reads as signed out. */
export async function newSession(
  agent: AgentProcess,
  entry: AcpAgentEntry,
  options: Omit<AgentStart, "host" | "model" | "instructions">,
) {
  try {
    const answer = await agent.request<{ sessionId: string }>("session/new", {
      cwd: options.cwd,
      mcpServers: [
        {
          name: MCP_SERVER,
          command: options.bridge.command,
          args: options.bridge.args,
          env: Object.entries(options.bridge.env).map(([name, value]) => ({ name, value })),
        },
      ],
    });
    return answer.sessionId;
  } catch (error) {
    if (error instanceof RpcError && /auth/i.test(`${error.message} ${error.code ?? ""}`))
      throw new Error(ACP_SIGNED_OUT(entry.name));
    throw error;
  }
}

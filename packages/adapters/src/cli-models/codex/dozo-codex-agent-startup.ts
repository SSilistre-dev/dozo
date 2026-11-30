import type { AgentStart } from "../dozo-agent.js";
import type { AgentProcess } from "../dozo-agent-rpc.js";
import { EXITED } from "../dozo-agent-rpc.js";

// The start of a Codex app server: version check, initialize, sign-in, thread and tool bridge.

const VERSIONS = { min: [0, 171, 0], below: [0, 172, 0] } as const;
const MCP_SERVER = "dozo";
const STARTUP_MS = 15_000;

export function versionInRange(text: string): boolean {
  const found = /(\d+)\.(\d+)\.(\d+)/.exec(text)?.slice(1).map(Number);
  if (!found) return false;
  const compare = (limit: readonly number[]) => {
    for (let index = 0; index < 3; index += 1)
      if (found[index] !== limit[index]) return found[index]! - limit[index]!;
    return 0;
  };
  return compare(VERSIONS.min) >= 0 && compare(VERSIONS.below) < 0;
}

export async function initialize(server: AgentProcess) {
  await server.request("initialize", {
    clientInfo: { name: "dozo", title: "Dozo", version: "1" },
    capabilities: { experimentalApi: false },
  });
  server.notify("initialized");
}

/** Whether Codex has the person's own sign-in; asked before any turn so none starts without. */
export async function signedIn(server: AgentProcess): Promise<boolean> {
  const answer = await server.request<{ account?: unknown }>("account/read", {});
  return Boolean(answer.account);
}

/** Starts a thread that asks the person, and only the person, before it acts beyond reading. */
export async function startThread(server: AgentProcess, options: Omit<AgentStart, "host">) {
  const started = await server.request<{ thread: { id: string } }>("thread/start", {
    cwd: options.cwd,
    ...(options.model ? { model: options.model } : {}),
    developerInstructions: options.instructions,
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandbox: "workspace-write",
    ephemeral: true,
    config: { mcp_servers: { [MCP_SERVER]: options.bridge } },
  });
  return started.thread.id;
}

/** Waits until Codex says the bridge to Dozo's tools is ready; false when it failed or never did. */
export function bridgeReady(server: AgentProcess): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(false), STARTUP_MS);
    const stop = server.on((message) => {
      if (message.method === EXITED) return finish(false);
      if (message.method !== "mcpServer/startupStatus/updated") return;
      if (message.params?.name !== MCP_SERVER) return;
      if (message.params.status === "ready") finish(true);
      else if (message.params.status === "failed" || message.params.status === "cancelled")
        finish(false);
    });
    function finish(ready: boolean) {
      clearTimeout(timer);
      stop();
      resolve(ready);
    }
  });
}

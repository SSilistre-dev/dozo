import { deadlineSignal } from "@rakazo/core";
import { isPortPreviewAddress } from "@rakazo/core/node/dozo-port-preview";
import { resolveSupervisorToken } from "@rakazo/core/node/secrets-guard";

/** How a computer listens on a port a bot asked to preview, and where to reach it when it does. */
export type PortTargetState =
  | { state: "open"; hostname: string }
  | { state: "loopback" | "closed" | "stopped" | "reserved" | "unavailable" };

/** The computer a port is read on, as the database has it. */
export interface PortTargetComputer {
  providerRef: string;
  homeKey: string;
  spaceId: string;
}

const SUPERVISOR_DEFAULT_URL = "http://127.0.0.1:7091";
const READ_DEADLINE_MS = 6_000;
const STATES = new Set(["loopback", "closed", "stopped", "reserved", "unavailable"]);

/**
 * Computers on the server's own host: the supervisor inspects the computer and reads its
 * listeners. It never starts or resumes one, so reading a port costs no computer time.
 */
export async function supervisorPortTarget(
  computer: PortTargetComputer,
  port: number,
  env: NodeJS.ProcessEnv = process.env,
  fetchFn: typeof fetch = fetch,
): Promise<PortTargetState> {
  const base = (env.SANDBOX_SUPERVISOR_URL ?? SUPERVISOR_DEFAULT_URL).replace(/\/$/, "");
  let res: Response;
  try {
    res = await fetchFn(
      `${base}/computers/${encodeURIComponent(computer.providerRef)}/dozo-port-target?port=${port}`,
      {
        headers: {
          authorization: `Bearer ${resolveSupervisorToken(env)}`,
          "x-rakazo-bot-id": computer.homeKey,
          "x-rakazo-space-id": computer.spaceId,
        },
        redirect: "error",
        signal: deadlineSignal(READ_DEADLINE_MS),
      },
    );
  } catch {
    // An unreachable supervisor says nothing about the port: no preview until it answers.
    return { state: "unavailable" };
  }
  let body: { state?: unknown; hostname?: unknown } | undefined;
  try {
    body = await res.json();
  } catch {
    // An answer that is not JSON says nothing about the port.
    return { state: "unavailable" };
  }
  if (body?.state === "open") {
    const target = { hostname: body.hostname, port };
    if (res.ok && isPortPreviewAddress(target)) return { state: "open", hostname: target.hostname };
    return { state: "unavailable" };
  }
  if (typeof body?.state === "string" && STATES.has(body.state))
    return { state: body.state as Exclude<PortTargetState["state"], "open"> };
  return { state: "unavailable" };
}

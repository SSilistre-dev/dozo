import { readFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { getLogger } from "@rakazo/logging";

// Agent mode's place in the server's data folder: the file that turns agents on and the mark a
// run keeps on disk while its agent works.

/**
 * Agent tools turned on by the file `<data>/dozo-agent-tools`, one provider id per line, which
 * servers set up before the setting (dozo-agent-modes.ts) still have: a line there stays on.
 */
export function enabledAgentProviders(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const file = agentDataFolder(env, "dozo-agent-tools");
  try {
    return new Set(
      readFileSync(file, "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Missing is the usual case. A file that cannot be read turns nothing on (the gate stays shut)
    // and is reported once, so the settings list that asks keeps answering.
    if (code !== "ENOENT" && !unreadableReported.has(file)) {
      unreadableReported.add(file);
      getLogger().warn("agent tools file cannot be read; no agent is turned on by it", {
        code,
        file,
      });
    }
    return new Set<string>();
  }
}

const unreadableReported = new Set<string>();

/** A place in the server's own data folder. */
export function agentDataFolder(env: NodeJS.ProcessEnv, ...parts: string[]): string {
  return join(resolve(env.DATA_DIR?.trim() || "./data"), ...parts);
}

export const dataFolder = (...parts: string[]) => agentDataFolder(process.env, ...parts);

/**
 * A run an agent started stays marked on disk until it ends. An attempt that finds the mark and
 * no live process of its own is a handover after a restart or another process: the agent's work
 * may have half happened, so the run ends as interrupted and is never started again.
 */
const runMark = (runId: string) => dataFolder("agent-runs", runId.replace(/[^\w-]/g, "_"));

export async function markRun(runId: string) {
  await mkdir(dataFolder("agent-runs"), { recursive: true, mode: 0o700 });
  await writeFile(runMark(runId), "", { mode: 0o600 });
}

export async function runMarked(runId: string) {
  try {
    await readFile(runMark(runId));
    return true;
  } catch {
    return false;
  }
}

export async function unmarkRun(runId: string) {
  await rm(runMark(runId), { force: true });
}

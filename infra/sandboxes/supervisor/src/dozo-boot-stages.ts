import { AsyncLocalStorage } from "node:async_hooks";
import { getLogger } from "@rakazo/logging";
import type { Context } from "hono";

/** Which way a start reached a running computer. */
export type BootPath = "reused" | "resumed" | "recreated" | "created";

interface BootTimer {
  startedAt: number;
  lastAt: number;
  /** Time already counted under another stage since the last lap (a nested span). */
  claimedMs: number;
  stagesMs: Record<string, number>;
  path?: BootPath;
}

const current = new AsyncLocalStorage<BootTimer>();

function addTo(timer: BootTimer, name: string, ms: number) {
  timer.stagesMs[name] = (timer.stagesMs[name] ?? 0) + Math.max(0, ms);
}

/** Counts the time since the last lap, less what nested spans claimed, under `name`. */
export function stageLap(name: string): void {
  const timer = current.getStore();
  if (!timer) return;
  const now = performance.now();
  addTo(timer, name, now - timer.lastAt - timer.claimedMs);
  timer.lastAt = now;
  timer.claimedMs = 0;
}

/** Counts a span that happened inside a lap, so the lap leaves it out. */
export function stageAdd(name: string, ms: number): void {
  const timer = current.getStore();
  if (!timer) return;
  addTo(timer, name, ms);
  timer.claimedMs += ms;
}

export function stagePath(path: BootPath): void {
  const timer = current.getStore();
  if (timer) timer.path = path;
}

/** The same call, its time counted under `name` for the start that made it. */
export function timedStage<T>(name: string, call: () => Promise<T>): () => Promise<T> {
  return async () => {
    const startedAt = performance.now();
    try {
      return await call();
    } finally {
      stageAdd(name, performance.now() - startedAt);
    }
  };
}

function roundedStages(stagesMs: Record<string, number>) {
  return Object.fromEntries(Object.entries(stagesMs).map(([name, ms]) => [name, Math.round(ms)]));
}

/**
 * Times a start of a computer. The stage durations go to the supervisor log as one line, and an
 * answer of 200 carries them as `stagesMs` (with the `path`), which the server adds to its own
 * line. Both fields are extra: a server that does not know them ignores them.
 */
export function withBootStages(handler: (c: Context) => Promise<Response>) {
  return async (c: Context): Promise<Response> => {
    const startedAt = performance.now();
    const timer: BootTimer = { startedAt, lastAt: startedAt, claimedMs: 0, stagesMs: {} };
    const response = await current.run(timer, () => handler(c));
    const stagesMs = roundedStages(timer.stagesMs);
    getLogger().info("computer.boot_stages", {
      "bot.id": c.req.header("x-rakazo-bot-id"),
      status: response.status,
      path: timer.path,
      totalMs: Math.round(performance.now() - startedAt),
      ...stagesMs,
    });
    if (response.status !== 200) return response;
    const body: unknown = await response.clone().json();
    return c.json({ ...(body as object), stagesMs, path: timer.path });
  };
}

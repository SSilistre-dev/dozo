import type { Listeners } from "@rakazo/core/listeners";
import { createListeners } from "@rakazo/core/listeners";
import type { PortPreviewTarget } from "@rakazo/core/node/dozo-port-preview";
import {
  isPortPreviewTarget,
  PORT_PREVIEW_TARGET_ENDPOINT,
} from "@rakazo/core/node/dozo-port-preview";

// What a preview knows about its sessions: the API's answer for each, how long it is reused, the
// streams that ask again and the connections held (dozo-port-preview-proxy.ts).

/** One preview's limits: request body, idle HTTP and WebSocket, and connections at once. */
export const PREVIEW_LIMITS = {
  maxBodyBytes: 10 * 1024 * 1024,
  httpIdleMs: 60_000,
  socketIdleMs: 10 * 60_000,
  maxConnections: 64,
  /** Connections one person holds across all previews. */
  maxConnectionsPerPerson: 64,
  recheckMs: 5_000,
  unconfirmedMs: 15_000,
  cachedSessions: 5_000,
};

export type Authorization =
  | { state: "open"; target: PortPreviewTarget }
  | { state: "refused" | "asleep" | "unreachable" | "unavailable" };

/** An API answer's JSON; one that cannot be read names nothing, so the request is not let through. */
export async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

export function createPreviewSessions({
  api,
  secret,
  limits,
}: {
  api: string;
  secret: string;
  limits: typeof PREVIEW_LIMITS;
}) {
  const confirmed = new Map<string, { label: string; target: PortPreviewTarget; until: number }>();
  const open = new Map<string, number>();

  async function ask(endpoint: string, body: Record<string, string>) {
    try {
      return await fetch(new URL(endpoint, api), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch {
      return null;
    }
  }

  /** Where this session's request goes; a yes is reused for a few seconds, a no never. */
  async function authorize(label: string, token: string, fresh = false): Promise<Authorization> {
    const cached = confirmed.get(token);
    if (!fresh && cached && cached.label === label && cached.until > performance.now())
      return { state: "open", target: cached.target };
    confirmed.delete(token);
    const res = await ask(PORT_PREVIEW_TARGET_ENDPOINT, { label, token });
    if (!res) return { state: "unavailable" };
    if (res.status === 403) return { state: "refused" };
    if (res.status === 502) return { state: "unreachable" };
    if (!res.ok) return { state: res.status === 503 ? "asleep" : "unavailable" };
    const target = await readJson(res);
    if (!isPortPreviewTarget(target)) return { state: "unavailable" };
    // Entries live seconds, so a full cache is simply dropped: each session asks again once.
    if (confirmed.size >= limits.cachedSessions) confirmed.clear();
    confirmed.set(token, { label, target, until: performance.now() + limits.recheckMs });
    return { state: "open", target };
  }

  const sameTarget = (a: PortPreviewTarget, b: PortPreviewTarget) =>
    a.hostname === b.hostname && a.port === b.port && a.container === b.container;
  const watched = new Map<string, { ends: Listeners; timer: ReturnType<typeof setTimeout> }>();

  /**
   * Ask again while responses or sockets stay open, once per session and target however many are
   * open; end them all on a no, a changed target or computer, or an API gone quiet too long.
   */
  function watch(label: string, token: string, target: PortPreviewTarget, end: () => void) {
    const key = `${token}\0${label}\0${target.hostname}\0${target.port}\0${target.container}`;
    let entry = watched.get(key);
    if (!entry) {
      let lastYes = performance.now();
      const ends = createListeners();
      const endAll = () => {
        watched.delete(key);
        ends.emit();
      };
      const tick = async () => {
        const result = await authorize(label, token, true);
        if (watched.get(key) !== created) return;
        if (result.state === "open") {
          if (!sameTarget(result.target, target)) return endAll();
          lastYes = performance.now();
        } else if (
          result.state !== "unavailable" ||
          performance.now() - lastYes > limits.unconfirmedMs
        ) {
          return endAll();
        }
        created.timer = setTimeout(tick, limits.recheckMs);
        created.timer.unref?.();
      };
      const created = { ends, timer: setTimeout(tick, limits.recheckMs) };
      created.timer.unref?.();
      watched.set(key, created);
      entry = created;
    }
    const current = entry;
    const unsubscribe = current.ends.subscribe(end);
    return () => {
      unsubscribe();
      if (current.ends.size === 0 && watched.get(key) === current) {
        clearTimeout(current.timer);
        watched.delete(key);
      }
    };
  }

  /** Hold one of the connections a preview or a person may have, or false when all are in use. */
  function hold(key: string, max: number): (() => void) | false {
    const count = open.get(key) ?? 0;
    if (count >= max) return false;
    open.set(key, count + 1);
    return () => {
      const left = open.get(key)! - 1;
      if (left <= 0) open.delete(key);
      else open.set(key, left);
    };
  }

  return { ask, authorize, watch, hold };
}

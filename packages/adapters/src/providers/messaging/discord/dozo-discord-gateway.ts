import { abortableDelay, errorStatus, jitterMs, retry } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";

/** GUILD_MESSAGES | DIRECT_MESSAGES. No privileged intent: Discord still sends the content of DMs and of messages that mention the bot. */
export const DISCORD_GATEWAY_INTENTS = (1 << 9) | (1 << 12);

/** The subset of the WHATWG WebSocket the gateway uses, so tests can pass a fake. */
export interface DiscordSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: "open" | "message" | "close" | "error",
    listener: (event: { data?: unknown; code?: number }) => void,
  ): void;
}

export interface DiscordGatewayOptions {
  token: string;
  intents: number;
  /** Each dispatch (op 0) in order, READY and RESUMED included; awaited before the next one is handled. A throw is logged, never stops the gateway. */
  onDispatch: (type: string, data: unknown) => Promise<void>;
  /** Test seams. */
  connect?: (url: string) => DiscordSocket;
  fetch?: typeof globalThis.fetch;
  apiBaseUrl?: string;
}

interface GatewayPayload {
  op: number;
  d: unknown;
  s?: number | null;
  t?: string | null;
}

/** Closes that retrying cannot fix: bad token, bad shard, or intents the bot may not use. */
const FATAL_CLOSE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
/** Closes after which the session cannot be resumed. */
const SESSION_CLOSE_CODES = new Set([4007, 4009]);
/** Discord invalidates the session on a 1000 or 1001 close, so any reconnect closes with another code. */
const RESUMABLE_CLOSE = 4000;
const MAX_BACKOFF_MS = 60_000;

export class DiscordGateway {
  private readonly options: DiscordGatewayOptions;
  private readonly connect: (url: string) => DiscordSocket;
  private readonly fetch: typeof globalThis.fetch;
  private readonly apiBaseUrl: string;
  private readonly stopping = new AbortController();
  private started = false;
  private socket: DiscordSocket | undefined;
  private heartbeat: ReturnType<typeof setTimeout> | undefined;
  private acked = true;
  private seq: number | null = null;
  private session: { id: string; resumeUrl: string } | undefined;
  private failures = 0;
  private dispatches = Promise.resolve();

  constructor(options: DiscordGatewayOptions) {
    this.options = options;
    this.connect = options.connect ?? ((url) => new WebSocket(url));
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.apiBaseUrl = options.apiBaseUrl ?? "https://discord.com/api/v10";
  }

  /** Starts connecting in the background; idempotent. */
  start(): void {
    if (this.started) return;
    this.started = true;
    void this.open(0);
  }

  /** Closes the socket, clears timers, never reconnects afterwards. */
  async stop(): Promise<void> {
    this.stopping.abort();
    this.drop(1000);
  }

  private async open(delayMs: number): Promise<void> {
    const { signal } = this.stopping;
    if (delayMs > 0) await abortableDelay(delayMs, signal);
    if (signal.aborted) return;
    try {
      const url = this.session?.resumeUrl ?? (await this.gatewayUrl(signal));
      if (signal.aborted) return;
      this.listen(this.connect(`${url}/?v=10&encoding=json`));
    } catch (error) {
      if (signal.aborted) return;
      getLogger().error("discord: cannot reach the gateway, stopping", {
        status: errorStatus(error),
      });
      void this.stop();
    }
  }

  /** Retries network and server failures; a refusal such as a bad token (401) ends the gateway. */
  private gatewayUrl(signal: AbortSignal): Promise<string> {
    return retry(
      async () => {
        const response = await this.fetch(`${this.apiBaseUrl}/gateway/bot`, {
          headers: { Authorization: `Bot ${this.options.token}` },
          signal,
        });
        if (!response.ok) {
          throw Object.assign(new Error(`gateway lookup failed (${response.status})`), {
            status: response.status,
          });
        }
        return ((await response.json()) as { url: string }).url;
      },
      {
        attempts: Number.POSITIVE_INFINITY,
        signal,
        onRetry: (error, attempt, delayMs) =>
          getLogger().warn("discord: gateway lookup failed, retrying", {
            status: errorStatus(error),
            attempt,
            delayMs,
          }),
      },
    );
  }

  private listen(socket: DiscordSocket): void {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      if (this.socket === socket) this.receive(JSON.parse(String(event.data)) as GatewayPayload);
    });
    socket.addEventListener("close", (event) => {
      if (this.socket === socket) this.closed(event.code ?? 1006);
    });
  }

  private receive({ op, d, s, t }: GatewayPayload): void {
    switch (op) {
      case 0: {
        const type = String(t);
        if (typeof s === "number") this.seq = s;
        if (type === "READY") {
          const ready = d as { session_id: string; resume_gateway_url: string };
          this.session = { id: ready.session_id, resumeUrl: ready.resume_gateway_url };
        }
        if (type === "READY" || type === "RESUMED") this.failures = 0;
        this.dispatches = this.dispatches
          .then(() => this.options.onDispatch(type, d))
          .catch((error) => getLogger().error("discord: dispatch handler failed", error, { type }));
        return;
      }
      case 1:
        this.beat();
        return;
      case 7:
        this.reopen(0);
        return;
      case 9:
        if (d === true) {
          this.reopen(0);
          return;
        }
        this.session = undefined;
        this.seq = null;
        this.reopen(1000 + Math.random() * 4000);
        return;
      case 10:
        this.hello((d as { heartbeat_interval: number }).heartbeat_interval);
        return;
      case 11:
        this.acked = true;
    }
  }

  private hello(intervalMs: number): void {
    this.acked = true;
    const tick = () => {
      if (!this.acked) {
        getLogger().warn("discord: heartbeat not acknowledged, reconnecting");
        this.reopen(0);
        return;
      }
      this.beat();
      this.heartbeat = setTimeout(tick, intervalMs);
    };
    this.heartbeat = setTimeout(tick, intervalMs * Math.random());

    const { token, intents } = this.options;
    if (this.session) {
      this.send({ op: 6, d: { token, session_id: this.session.id, seq: this.seq } });
      return;
    }
    const properties = { os: process.platform, browser: "dozo", device: "dozo" };
    this.send({ op: 2, d: { token, intents, properties } });
  }

  private beat(): void {
    this.acked = false;
    this.send({ op: 1, d: this.seq });
  }

  private send(payload: { op: number; d: unknown }): void {
    this.socket?.send(JSON.stringify(payload));
  }

  private closed(code: number): void {
    this.drop(RESUMABLE_CLOSE);
    if (FATAL_CLOSE_CODES.has(code)) {
      getLogger().error("discord: gateway refused the connection, stopping", { code });
      void this.stop();
      return;
    }
    if (SESSION_CLOSE_CODES.has(code)) {
      this.session = undefined;
      this.seq = null;
    }
    const delayMs = jitterMs(Math.min(1000 * 2 ** this.failures, MAX_BACKOFF_MS));
    this.failures += 1;
    getLogger().warn("discord: gateway connection closed, reconnecting", { code, delayMs });
    void this.open(delayMs);
  }

  private reopen(delayMs: number): void {
    this.drop(RESUMABLE_CLOSE);
    void this.open(delayMs);
  }

  /** Detaches the current socket first, so its own close event is ignored. */
  private drop(code: number): void {
    clearTimeout(this.heartbeat);
    const socket = this.socket;
    this.socket = undefined;
    socket?.close(code);
  }
}

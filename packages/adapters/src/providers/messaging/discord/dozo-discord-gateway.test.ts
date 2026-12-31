import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiscordGatewayOptions, DiscordSocket } from "./dozo-discord-gateway.js";
import { DISCORD_GATEWAY_INTENTS, DiscordGateway } from "./dozo-discord-gateway.js";

type Listener = (event: { data?: unknown; code?: number }) => void;

class FakeSocket implements DiscordSocket {
  readonly url: string;
  readonly sent: unknown[] = [];
  readonly closes: (number | undefined)[] = [];
  private readonly listeners = new Map<string, Listener>();

  constructor(url: string) {
    this.url = url;
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(code?: number): void {
    this.closes.push(code);
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, listener);
  }

  receive(payload: object): void {
    this.listeners.get("message")?.({ data: JSON.stringify(payload) });
  }

  end(code?: number): void {
    this.listeners.get("close")?.({ code });
  }
}

const GATEWAY_URL = "wss://gateway.test/?v=10&encoding=json";
const RESUME_URL = "wss://resume.test/?v=10&encoding=json";
const HELLO = { op: 10, d: { heartbeat_interval: 45_000 } };
const READY = {
  op: 0,
  s: 1,
  t: "READY",
  d: { session_id: "session-1", resume_gateway_url: "wss://resume.test" },
};
const IDENTIFY = {
  op: 2,
  d: { token: "test-token", intents: DISCORD_GATEWAY_INTENTS, properties: expect.any(Object) },
};
const lookup = async () => Response.json({ url: "wss://gateway.test" });

function harness(overrides: Partial<DiscordGatewayOptions> = {}) {
  const sockets: FakeSocket[] = [];
  const dispatched: [string, unknown][] = [];
  const gateway = new DiscordGateway({
    token: "test-token",
    intents: DISCORD_GATEWAY_INTENTS,
    onDispatch: async (type, data) => {
      dispatched.push([type, data]);
    },
    connect: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    fetch: lookup,
    ...overrides,
  });
  return { gateway, sockets, dispatched };
}

async function connectedGateway(overrides: Partial<DiscordGatewayOptions> = {}) {
  const { gateway, sockets, dispatched } = harness(overrides);
  gateway.start();
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0]!;
  socket.receive(HELLO);
  socket.receive(READY);
  return { gateway, sockets, socket, dispatched };
}

describe("DiscordGateway", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("identifies, heartbeats with the last sequence and dispatches in order", async () => {
    const { socket, dispatched } = await connectedGateway();
    socket.receive({ op: 0, s: 2, t: "MESSAGE_CREATE", d: { id: "m1" } });
    socket.receive({ op: 0, s: 3, t: "MESSAGE_CREATE", d: { id: "m2" } });
    await vi.advanceTimersByTimeAsync(22_500);

    expect(socket.url).toBe(GATEWAY_URL);
    expect(socket.sent).toEqual([IDENTIFY, { op: 1, d: 3 }]);
    expect(dispatched).toEqual([
      ["READY", READY.d],
      ["MESSAGE_CREATE", { id: "m1" }],
      ["MESSAGE_CREATE", { id: "m2" }],
    ]);
  });

  it("uses the global WebSocket and fetch against the Discord API by default", async () => {
    const opened: string[] = [];
    const fetch = vi.fn(lookup);
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal(
      "WebSocket",
      class extends FakeSocket {
        constructor(url: string) {
          super(url);
          opened.push(url);
        }
      },
    );
    new DiscordGateway({
      token: "test-token",
      intents: DISCORD_GATEWAY_INTENTS,
      onDispatch: async () => undefined,
    }).start();

    await vi.waitFor(() => expect(opened).toEqual([GATEWAY_URL]));
    expect(fetch).toHaveBeenCalledWith(
      "https://discord.com/api/v10/gateway/bot",
      expect.objectContaining({
        headers: { Authorization: "Bot test-token" },
        redirect: "error",
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("opens one socket when started twice", async () => {
    const fetch = vi.fn(lookup);
    const { gateway, sockets } = harness({ fetch });
    gateway.start();
    gateway.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { status: 503, sockets: 1, calls: 2 },
    { status: 401, sockets: 0, calls: 1 },
  ])("after a $status gateway lookup opens $sockets socket(s)", async (expected) => {
    const cancel = vi.fn();
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response(new ReadableStream({ cancel }), { status: expected.status }),
      )
      .mockImplementation(lookup);
    const { gateway, sockets } = harness({ fetch });
    gateway.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => {
      expect(sockets).toHaveLength(expected.sockets);
      expect(fetch).toHaveBeenCalledTimes(expected.calls);
    });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("waits for Discord's Retry-After before the next gateway lookup", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "4" } }))
      .mockImplementation(lookup);
    const { gateway, sockets } = harness({ fetch });
    gateway.start();
    await vi.advanceTimersByTimeAsync(3_999);
    expect(fetch).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sockets[0]?.url).toBe(GATEWAY_URL);
    await gateway.stop();
  });

  it("cancels the pending gateway body on stop without reconnecting", async () => {
    const cancel = vi.fn();
    const fetch = vi.fn(async () => new Response(new ReadableStream({ cancel })));
    const { gateway, sockets } = harness({ fetch });
    gateway.start();
    await vi.advanceTimersByTimeAsync(0);
    await gateway.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(0);
  });

  it("never opens a socket from an oversized gateway response", async () => {
    const response = Response.json(
      { url: "wss://oversized.test" },
      { headers: { "Content-Length": "1000001" } },
    );
    const cancel = vi.spyOn(response.body!, "cancel");
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response)
      .mockImplementation(lookup);
    const { gateway, sockets } = harness({ fetch });
    gateway.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(cancel).toHaveBeenCalledOnce();
    expect(sockets.map((socket) => socket.url)).toEqual([GATEWAY_URL]);
    await gateway.stop();
  });

  it("keeps dispatching after a handler throws", async () => {
    const seen: unknown[] = [];
    const { socket } = await connectedGateway({
      onDispatch: async (_type, data) => {
        if ((data as { id?: string }).id === "bad") throw new Error("handler failed");
        seen.push(data);
      },
    });
    socket.receive({ op: 0, s: 2, t: "MESSAGE_CREATE", d: { id: "bad" } });
    socket.receive({ op: 0, s: 3, t: "MESSAGE_CREATE", d: { id: "m2" } });
    await vi.waitFor(() => expect(seen).toEqual([READY.d, { id: "m2" }]));
  });

  it("answers a heartbeat request from the server at once", async () => {
    const { socket } = await connectedGateway();
    socket.receive({ op: 1, d: null });
    expect(socket.sent).toEqual([IDENTIFY, { op: 1, d: 1 }]);
  });

  it("resumes when a heartbeat goes unacknowledged", async () => {
    const { socket, sockets } = await connectedGateway();
    await vi.advanceTimersByTimeAsync(22_500);
    socket.receive({ op: 11, d: null });
    await vi.advanceTimersByTimeAsync(45_000);
    expect(sockets).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(45_000);
    expect(socket.closes).toEqual([4000]);
    expect(sockets[1]?.url).toBe(RESUME_URL);
  });

  it.each([
    { reason: "a close with code 1006", trigger: (socket: FakeSocket) => socket.end(1006) },
    { reason: "a close without a code", trigger: (socket: FakeSocket) => socket.end() },
    { reason: "Reconnect (op 7)", trigger: (socket: FakeSocket) => socket.receive({ op: 7 }) },
    {
      reason: "a resumable Invalid Session",
      trigger: (socket: FakeSocket) => socket.receive({ op: 9, d: true }),
    },
  ])("resumes the session after $reason", async ({ trigger }) => {
    const { socket, sockets } = await connectedGateway();
    socket.receive({ op: 0, s: 2, t: "MESSAGE_CREATE", d: { id: "m1" } });
    trigger(socket);
    await vi.advanceTimersByTimeAsync(750);
    expect(sockets).toHaveLength(2);

    socket.receive({ op: 1, d: null });
    expect(socket.sent).toHaveLength(1);
    const resumed = sockets[1]!;
    resumed.receive(HELLO);
    expect(resumed.url).toBe(RESUME_URL);
    expect(resumed.sent).toEqual([
      { op: 6, d: { token: "test-token", session_id: "session-1", seq: 2 } },
    ]);
  });

  it.each([
    {
      reason: "an Invalid Session",
      trigger: (socket: FakeSocket) => socket.receive({ op: 9, d: false }),
      waitMs: 3_000,
    },
    { reason: "close 4007", trigger: (socket: FakeSocket) => socket.end(4007), waitMs: 750 },
  ])("identifies afresh after $reason", async ({ trigger, waitMs }) => {
    const { socket, sockets } = await connectedGateway();
    trigger(socket);
    await vi.advanceTimersByTimeAsync(waitMs - 1);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(sockets).toHaveLength(2));

    const fresh = sockets[1]!;
    fresh.receive(HELLO);
    await vi.advanceTimersByTimeAsync(22_500);
    expect(fresh.url).toBe(GATEWAY_URL);
    expect(fresh.sent).toEqual([IDENTIFY, { op: 1, d: null }]);
  });

  it("does not reconnect after a fatal close", async () => {
    const { socket, sockets } = await connectedGateway();
    socket.end(4004);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets).toHaveLength(1);
  });

  it("closes on stop and never reconnects", async () => {
    const { gateway, socket, sockets } = await connectedGateway();
    await gateway.stop();
    socket.end(1000);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(socket.closes).toEqual([1000]);
    expect(sockets).toHaveLength(1);
  });

  it("does not reconnect when stopped during a reconnect wait", async () => {
    const { gateway, socket, sockets } = await connectedGateway();
    socket.end(1006);
    await gateway.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets).toHaveLength(1);
  });

  it("opens no socket when stopped during the gateway lookup", async () => {
    const { gateway, sockets } = harness({
      fetch: (_input, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal;
          signal?.addEventListener("abort", () => reject(signal?.reason));
        }),
    });
    gateway.start();
    await gateway.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets).toHaveLength(0);
  });
});

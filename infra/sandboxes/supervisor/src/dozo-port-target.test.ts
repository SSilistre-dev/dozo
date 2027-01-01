import { resolveSupervisorToken } from "@rakazo/core/node/secrets-guard";
import type Docker from "dockerode";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { computerNetworkNameFor } from "./computer-spec.js";
import type { PortTargetDeps } from "./dozo-port-target.js";
import { listening, portTarget, portTargetRoute, reservedPorts } from "./dozo-port-target.js";
import { ComputerIdentityError } from "./identity.js";

const HEADER =
  "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
/** One /proc/net line: the address in the kernel's hex, the port, and the socket state. */
const line = (address: string, port: number, state = "0A") =>
  `   0: ${address}:${port.toString(16).toUpperCase().padStart(4, "0")} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 1`;
const ANY4 = "00000000";
const LOOP4 = "0100007F";
const ANY6 = "00000000000000000000000000000000";
const LOOP6 = "00000000000000000000000001000000";
const MAPPED_LOOP6 = "0000000000000000FFFF00000100007F";

describe("reading how a computer listens", () => {
  it("is open when any listener takes connections from outside", () => {
    expect(listening([HEADER, line(LOOP4, 3000), line(ANY4, 3000)].join("\n"), 3000)).toBe("open");
    expect(listening([HEADER, line(ANY6, 3000)].join("\n"), 3000)).toBe("open");
    expect(listening(line("0200D60A", 3000), 3000)).toBe("open");
    expect(listening(line("00FD0000000000000000000002000000", 3000), 3000)).toBe("open");
  });

  it("is loopback when every listener is on 127.0.0.1 or ::1", () => {
    expect(
      listening([line(LOOP4, 3000), line(LOOP6, 3000), line(MAPPED_LOOP6, 3000)].join("\n"), 3000),
    ).toBe("loopback");
  });

  it("is closed with no listener on the port, counting only listening sockets", () => {
    expect(listening([HEADER, line(ANY4, 3001), line(ANY4, 3000, "01"), ""].join("\n"), 3000)).toBe(
      "closed",
    );
  });

  it("reserves the computer's own control, screen and browser debugger ports", () => {
    expect([...reservedPorts()].sort()).toEqual([6080, 7070, 9222]);
    expect([...reservedPorts([0, 2])].sort()).toEqual([6080, 7070, 9222, 9224]);
  });
});

const network = computerNetworkNameFor("bot");
function deps(
  overrides: {
    running?: boolean;
    networkMode?: string;
    address?: string;
    procNet?: string;
    inspect?: PortTargetDeps["inspect"];
  } = {},
) {
  const info = {
    State: { Running: overrides.running ?? true },
    HostConfig: { NetworkMode: overrides.networkMode ?? network },
    NetworkSettings: { Networks: { [network]: { IPAddress: overrides.address ?? "10.214.0.2" } } },
  } as unknown as Docker.ContainerInspectInfo;
  const container = {} as Docker.Container;
  return {
    inspect: overrides.inspect ?? vi.fn(async () => ({ container, info })),
    readProcNet: vi.fn(async () => overrides.procNet ?? line(ANY4, 3000)),
    joinPeers: vi.fn(async () => undefined),
    reserved: (_id: string) => new Set([7070, 6080]),
  } satisfies PortTargetDeps;
}
const identity = { botId: "bot", spaceId: "space" };

describe("a port target", () => {
  it("names the computer's address on its bot's network, and joins the web server to it", async () => {
    const d = deps();
    await expect(portTarget("computer", identity, 3000, d)).resolves.toEqual({
      state: "open",
      hostname: "10.214.0.2",
    });
    expect(d.inspect).toHaveBeenCalledWith("computer", "bot", "space");
    expect(d.joinPeers).toHaveBeenCalledOnce();
  });

  it("answers loopback and closed without joining anyone", async () => {
    const loop = deps({ procNet: line(LOOP4, 3000) });
    await expect(portTarget("computer", identity, 3000, loop)).resolves.toEqual({
      state: "loopback",
    });
    const closed = deps({ procNet: "" });
    await expect(portTarget("computer", identity, 3000, closed)).resolves.toEqual({
      state: "closed",
    });
    expect(loop.joinPeers).not.toHaveBeenCalled();
  });

  it("never reads a stopped computer, so nothing starts it", async () => {
    const d = deps({ running: false });
    await expect(portTarget("computer", identity, 3000, d)).resolves.toEqual({ state: "stopped" });
    expect(d.readProcNet).not.toHaveBeenCalled();
  });

  it("refuses reserved and out-of-range ports before looking at the computer", async () => {
    const d = deps();
    for (const port of [7070, 6080, 80, 70000, Number.NaN])
      await expect(portTarget("computer", identity, port, d)).resolves.toEqual({
        state: "reserved",
      });
    expect(d.inspect).not.toHaveBeenCalled();
  });

  it("gives no address from any network but the bot's own", async () => {
    await expect(
      portTarget("computer", identity, 3000, deps({ networkMode: "bridge" })),
    ).resolves.toEqual({
      state: "unavailable",
    });
    await expect(portTarget("computer", identity, 3000, deps({ address: "" }))).resolves.toEqual({
      state: "unavailable",
    });
  });
});

describe("the route", () => {
  function app(d: PortTargetDeps) {
    const app = new Hono();
    app.get("/computers/:id/dozo-port-target", portTargetRoute(d));
    return app;
  }
  const get = (a: Hono, query = "?port=3000") =>
    a.request(`/computers/computer/dozo-port-target${query}`, {
      headers: { "x-rakazo-bot-id": "bot", "x-rakazo-space-id": "space" },
    });

  it("answers the target for the bot and Space the headers name", async () => {
    const d = deps();
    const res = await get(app(d));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: "open", hostname: "10.214.0.2" });
  });

  it("answers 400 for a port it will not read", async () => {
    expect((await get(app(deps()), "?port=abc")).status).toBe(400);
    expect((await get(app(deps()), "")).status).toBe(400);
  });

  it("answers another bot's computer like a missing one", async () => {
    const mismatch = deps({
      inspect: vi.fn(async () => Promise.reject(new ComputerIdentityError("mismatch"))),
    });
    expect((await get(app(mismatch))).status).toBe(404);
    const gone = deps({
      inspect: vi.fn(async () =>
        Promise.reject(Object.assign(new Error("no"), { statusCode: 404 })),
      ),
    });
    const res = await get(app(gone));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ state: "stopped" });
  });

  it("answers a Docker failure as unavailable", async () => {
    const failing = deps({ inspect: vi.fn(async () => Promise.reject(new Error("docker down"))) });
    const res = await get(app(failing));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ state: "unavailable" });
  });
});

const mocks = vi.hoisted(() => ({
  getContainer: vi.fn(),
  getNetwork: vi.fn(),
  listContainers: vi.fn(),
}));
const exec = vi.hoisted(() => ({
  run: vi.fn(async () => ({ stdout: "", stderr: "", code: 0 })),
}));
vi.mock("./exec.js", async (original) => ({
  ...(await original<typeof import("./exec.js")>()),
  runContainerCommand: exec.run,
}));
vi.mock("dockerode", () => ({
  default: class {
    getContainer = mocks.getContainer;
    getNetwork = mocks.getNetwork;
    listContainers = mocks.listContainers;
    version = vi.fn();
  },
}));

describe("the supervisor's own route", () => {
  beforeEach(() => {
    exec.run.mockResolvedValue({ stdout: "", stderr: "", code: 0 });
    mocks.getContainer.mockReturnValue({
      inspect: vi.fn(async () => ({
        Id: "computer",
        Config: {
          Labels: { "rakazo.managed": "true", "rakazo.botId": "bot", "rakazo.spaceId": "space" },
        },
        HostConfig: { NetworkMode: network },
        State: { Running: true },
        NetworkSettings: { Networks: { [network]: { IPAddress: "10.214.0.2" } } },
      })),
    });
  });

  it("asks for the service token and reads the bot's own container", async () => {
    const { supervisorApp } = await import("./index.js");
    const path = "/computers/computer/dozo-port-target?port=3000";
    expect((await supervisorApp.request(path)).status).toBe(401);
    const res = await supervisorApp.request(path, {
      headers: {
        authorization: `Bearer ${resolveSupervisorToken(process.env)}`,
        "x-rakazo-bot-id": "bot",
        "x-rakazo-space-id": "space",
      },
    });
    expect({ status: res.status, body: await res.text() }).toEqual({
      status: 200,
      body: JSON.stringify({ state: "closed" }),
    });
  });

  it("reads the socket tables by absolute path, with what the computer prints capped", async () => {
    const { MAX_PROC_NET_BYTES, PROC_NET_COMMAND } = await import("./dozo-port-target.js");
    expect(PROC_NET_COMMAND[0]).toBe("/usr/bin/head");
    expect(PROC_NET_COMMAND).toContain(String(MAX_PROC_NET_BYTES));
    exec.run.mockResolvedValue({
      stdout: "x".repeat(MAX_PROC_NET_BYTES + 10),
      stderr: "",
      code: 0,
    });
    const { supervisorApp } = await import("./index.js");
    const res = await supervisorApp.request("/computers/computer/dozo-port-target?port=3000", {
      headers: {
        authorization: `Bearer ${resolveSupervisorToken(process.env)}`,
        "x-rakazo-bot-id": "bot",
        "x-rakazo-space-id": "space",
      },
    });
    expect(await res.json()).toEqual({ state: "closed" });
    expect(exec.run).toHaveBeenCalledWith(expect.anything(), PROC_NET_COMMAND, expect.anything());
  });
});

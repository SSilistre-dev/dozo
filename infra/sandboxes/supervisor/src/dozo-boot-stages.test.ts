import type * as NodeFsPromises from "node:fs/promises";
import path from "node:path";
import { resolveSupervisorToken } from "@rakazo/core/node/secrets-guard";
import { deferred } from "@rakazo/core/test-async";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computerNetworkNameFor, hostComputerUser } from "./computer-spec.js";
import { stageAdd, stageLap, stagePath, timedStage } from "./dozo-boot-stages.js";

// Runs on the branded tree only: the start route reaches the stage timer through anchored brand
// rules. The Docker doubles follow dozo-memory-budget-route.test.ts.

const GB = 1024 ** 3;

const mocks = vi.hoisted(() => ({
  docker: {
    version: vi.fn(),
    getImage: vi.fn(),
    getContainer: vi.fn(),
    listContainers: vi.fn(),
    createContainer: vi.fn(),
    createNetwork: vi.fn(),
    getNetwork: vi.fn(),
    listNetworks: vi.fn(),
  },
  assertHomeWritable: vi.fn(),
  verifyRestrictedEgress: vi.fn(),
  logged: [] as { message: string; fields: Record<string, unknown> }[],
}));
vi.mock("@rakazo/logging", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@rakazo/logging")>();
  return {
    ...actual,
    getLogger: () =>
      new Proxy(actual.getLogger(), {
        get(target, property) {
          if (property === "info") {
            return (message: string, fields: Record<string, unknown>) =>
              mocks.logged.push({ message, fields });
          }
          const value = Reflect.get(target, property);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
  };
});
vi.mock("dockerode", () => ({
  default: class {
    version = mocks.docker.version;
    getImage = mocks.docker.getImage;
    getContainer = mocks.docker.getContainer;
    listContainers = mocks.docker.listContainers;
    createContainer = mocks.docker.createContainer;
    createNetwork = mocks.docker.createNetwork;
    getNetwork = mocks.docker.getNetwork;
    listNetworks = mocks.docker.listNetworks;
  },
}));
vi.mock("./home-ownership.js", () => ({ assertComputerHomeWritable: mocks.assertHomeWritable }));
vi.mock("./egress-probe.js", () => ({
  EgressNotEnforced: class EgressNotEnforced extends Error {},
  verifyRestrictedEgress: mocks.verifyRestrictedEgress,
}));
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof NodeFsPromises>()),
  mkdir: vi.fn(),
}));

const labels = { "rakazo.managed": "true", "rakazo.botId": "bot", "rakazo.spaceId": "space" };
const IMAGE_ID = "current-image";

/** What the supervisor lists as running: one other bot's computer holding 4 GB. */
let running: { Id: string; Labels: Record<string, string> }[];

function otherComputer() {
  return { Id: "other", Labels: { "rakazo.botId": "other-bot" } };
}

/** The 4 GB computer every request below asks for, against a 6 GB total. */
const size = { vcpus: 1, memoryGb: 4 };

function existingComputer(overrides: { image?: string; running?: boolean } = {}) {
  const info = {
    Image: overrides.image ?? IMAGE_ID,
    Config: { User: hostComputerUser(), Labels: labels },
    HostConfig: {
      Memory: 2 * GB,
      NetworkMode: computerNetworkNameFor("bot"),
      PortBindings: { "7070/tcp": [{ HostIp: "127.0.0.1", HostPort: "0" }] },
    },
    State: { Running: overrides.running ?? false },
    NetworkSettings: {
      Ports: { "6080/tcp": [{ HostIp: "127.0.0.1", HostPort: "1" }] },
      Networks: { [computerNetworkNameFor("bot")]: { NetworkID: "bot-network" } },
    },
  };
  return {
    id: "existing",
    inspect: vi.fn().mockResolvedValue(info),
    start: vi.fn().mockResolvedValue(undefined),
    update: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  };
}

/** Docker as the supervisor sees it: the bot's own computer (if any) and the running others. */
function dockerWith(existing?: ReturnType<typeof existingComputer>) {
  const network = { remove: vi.fn().mockResolvedValue(undefined) };
  const created = { id: "new-computer", start: vi.fn(), remove: vi.fn() };
  mocks.docker.getImage.mockReturnValue({ inspect: vi.fn().mockResolvedValue({ Id: IMAGE_ID }) });
  mocks.docker.listContainers.mockImplementation(async (options?: { all?: boolean }) =>
    options?.all ? (existing ? [{ Id: existing.id }] : []) : running,
  );
  mocks.docker.getContainer.mockImplementation((id: string) =>
    id === "other" ? { inspect: async () => ({ HostConfig: { Memory: 4 * GB } }) } : existing,
  );
  mocks.docker.createNetwork.mockResolvedValue(network);
  mocks.docker.listNetworks.mockResolvedValue([]);
  mocks.docker.getNetwork.mockReturnValue({
    inspect: vi.fn().mockResolvedValue({ Id: "bot-network" }),
  });
  mocks.docker.createContainer.mockResolvedValue(created);
  return { network, created };
}

async function start(botId = "bot") {
  const { supervisorApp } = await import("./index.js");
  return supervisorApp.request("/computers", {
    method: "POST",
    headers: {
      authorization: `Bearer ${resolveSupervisorToken(process.env)}`,
      "content-type": "application/json",
      "x-rakazo-bot-id": botId,
      "x-rakazo-space-id": "space",
    },
    body: JSON.stringify({
      botId,
      spaceId: "space",
      homePath: path.join(process.env.DATA_DIR ?? "", "homes", botId),
      size,
    }),
  });
}


const ALWAYS = ["lockWaitMs", "imageMs", "egressMs", "inspectMs", "memoryWaitMs", "startMs"];
const NEW_OR_REPLACED = [
  "spaceLockMs",
  "homeWritableMs",
  "networkMs",
  "removeMs",
  "createMs",
];

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  mocks.logged.length = 0;
  mocks.verifyRestrictedEgress.mockResolvedValue(undefined);
  running = [];
  vi.stubEnv("HOSTNAME", "");
  vi.stubEnv("DATA_DIR", "/tmp/dozo-boot-stages-test");
  vi.stubEnv("SANDBOX_SCREEN_NETWORK", "published");
  vi.stubEnv("SANDBOX_SCREEN_HOST", "127.0.0.1");
  vi.stubEnv("SANDBOX_CONTROL_VIA_LOOPBACK", "true");
  vi.stubEnv("RAKAZO_COMPUTER_MEMORY_TOTAL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function answer(response: Response) {
  expect(response.status).toBe(200);
  return (await response.json()) as { stagesMs: Record<string, number>; path: string };
}

function expectDurations(stagesMs: Record<string, number>, names: string[]) {
  expect(Object.keys(stagesMs).sort()).toEqual([...names].sort());
  for (const ms of Object.values(stagesMs)) expect(Number.isInteger(ms) && ms >= 0).toBe(true);
}

describe("the stage timer outside a computer start", () => {
  it("counts nothing and changes nothing", async () => {
    stageLap("x");
    stageAdd("x", 5);
    stagePath("reused");
    expect(await timedStage("x", async () => 7)()).toBe(7);
  });
});

describe("the stage durations of a computer start", () => {
  it("reports every stage of a first start, and logs them in one line", async () => {
    dockerWith();
    const body = await answer(await start());
    expect(body.path).toBe("created");
    expectDurations(body.stagesMs, [...ALWAYS, ...NEW_OR_REPLACED]);
    expect(mocks.logged).toEqual([
      {
        message: "computer.boot_stages",
        fields: expect.objectContaining({
          status: 200,
          path: "created",
          totalMs: expect.any(Number),
          ...body.stagesMs,
        }),
      },
    ]);
  });

  it("reports the stages of a resume of a stopped computer", async () => {
    dockerWith(existingComputer());
    const body = await answer(await start());
    expect(body.path).toBe("resumed");
    expectDurations(body.stagesMs, ALWAYS);
  });

  it("reports a running computer as reused", async () => {
    dockerWith(existingComputer({ running: true }));
    const body = await answer(await start());
    expect(body.path).toBe("reused");
    expectDurations(
      body.stagesMs,
      ALWAYS.filter((name) => name !== "memoryWaitMs"),
    );
  });

  it("reports a replaced computer as recreated, with its removal", async () => {
    dockerWith(existingComputer({ image: "older-image" }));
    const body = await answer(await start());
    expect(body.path).toBe("recreated");
    expectDurations(body.stagesMs, [...ALWAYS, ...NEW_OR_REPLACED]);
  });

  it("counts the wait for the memory budget apart from the stage it fell in", async () => {
    vi.stubEnv("RAKAZO_COMPUTER_MEMORY_TOTAL", "6g");
    dockerWith();
    const { holdComputerMemory } = await import("./dozo-memory-budget.js");
    const blocker = await holdComputerMemory(mocks.docker as never, 1);
    const pending = start();
    // The network is made just before the memory hold, so the start is waiting from here on.
    await vi.waitFor(() => expect(mocks.docker.createNetwork).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 80));
    blocker();
    const body = await answer(await pending);
    expect(body.stagesMs.memoryWaitMs).toBeGreaterThanOrEqual(40);
    expect(body.stagesMs.createMs).toBeLessThan(40);
  });

  it("logs the stages of a refused start without an answer body to carry them", async () => {
    vi.stubEnv("RAKAZO_COMPUTER_MEMORY_TOTAL", "1g");
    dockerWith();
    const response = await start();
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "Computer memory budget reached" });
    expect(mocks.logged[0]?.fields).toMatchObject({ status: 429 });
  });
});

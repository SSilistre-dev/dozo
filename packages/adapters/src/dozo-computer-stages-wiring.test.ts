import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import type { AdapterContext } from "@rakazo/adapter-kit";
import type * as Db from "@rakazo/db";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { recordComputerRunStart } from "@rakazo/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { provisionComputer } from "./computers/computer-lifecycle.js";
import { HostAwareSandbox } from "./computers/sandbox/host-aware-sandbox.js";
import { unusedComputerPlan } from "./dozo-computer-plan.test-support.js";
import { DockerSandboxProvider } from "./providers/computer/docker/docker-sandbox.js";
import { FakeSandboxProvider } from "./providers/computer/fake/fake-sandbox.js";
import { InMemoryJobQueue } from "./runs/wakeups/wakeup.js";
import { LocalAgentHomeStore } from "./storage/home.js";

// Runs on the branded tree only: the lifecycle reaches the step timer through anchored brand
// rules. The doubles follow dozo-computer-capacity.test.ts.

const logged = vi.hoisted(() => [] as { message: string; fields: Record<string, unknown> }[]);
vi.mock("@rakazo/logging", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@rakazo/logging")>();
  type Logger = ReturnType<typeof actual.getLogger>;
  const capture = (logger: Logger): Logger =>
    new Proxy(logger, {
      get(target, property) {
        if (property === "info") {
          return (message: string, fields: Record<string, unknown>) =>
            logged.push({ message, fields });
        }
        if (property === "child")
          return (...args: Parameters<Logger["child"]>) => capture(target.child(...args));
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return { ...actual, getLogger: () => capture(actual.getLogger()) };
});

vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  planComputerStart: vi.fn(async () => ({ size: "standard", trial: false })),
  recordComputerRunStart: vi.fn(async () => undefined),
}));

const context = {
  operationId: "test",
  traceId: "test",
  spaceId: "space",
  userId: "user",
  botId: "bot",
  signal: new AbortController().signal,
} satisfies AdapterContext;

async function fixture(state: string) {
  const directory = await mkdtemp(path.join(process.cwd(), ".computer-stages-"));
  const row = {
    id: "computer",
    spaceId: context.spaceId,
    userId: context.userId,
    homeKey: "bot",
    providerRef: "provider",
    kind: "docker",
    scope: "team",
    state,
    restorePending: false,
    screenGeneration: 7,
    maintenanceId: null as string | null,
    controlLeaseId: null,
    updatedAt: new Date("2024-01-01T00:00:00Z"),
  };
  const updateMany = vi.fn(async ({ where, data }) => {
    if (
      Object.entries(where).some(
        ([key, value]) => key in row && row[key as keyof typeof row] !== value,
      )
    )
      return { count: 0 };
    // Prisma leaves a field set to undefined as it was.
    Object.assign(row, Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)));
    return { count: 1 };
  });
  const docker = new DockerSandboxProvider("http://supervisor.test", "test-token");
  const ref = {
    id: "provider",
    providerRef: "provider",
    botId: "bot",
    kind: "docker" as const,
    fresh: false,
  };
  const provision = vi.spyOn(docker, "provision");
  vi.spyOn(docker, "prepare").mockResolvedValue(undefined);
  vi.spyOn(docker, "execute").mockImplementation(async function* () {
    yield { type: "exit", code: 0 };
  });
  const prisma = {
    computer: { findUniqueOrThrow: vi.fn(async () => ({ ...row })), updateMany },
    ...unusedComputerPlan,
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const deps = {
    prisma: prisma as unknown as PrismaClient,
    sandbox: new HostAwareSandbox(docker, new FakeSandboxProvider(), async () => false),
    home: new LocalAgentHomeStore(directory),
    jobs: new InMemoryJobQueue(),
    events: {} as ThreadEvents,
    dataDir: directory,
  };
  return {
    row,
    ref,
    deps,
    provision,
    cleanup: () => rm(directory, { recursive: true, force: true }),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(recordComputerRunStart).mockClear();
  logged.length = 0;
});

const provisioned = () => logged.find((line) => line.message === "computer.provisioned")?.fields;

describe("the line a provisioned computer logs", () => {
  it("adds the server's steps and the supervisor's to the existing fields", async () => {
    const f = await fixture("stopped");
    try {
      f.provision.mockResolvedValueOnce({ ...f.ref, started: true, stagesMs: { createMs: 7 } });
      await provisionComputer(f.deps, "computer", context, "bot");
      expect(provisioned()).toMatchObject({
        operation: "resume",
        durationMs: expect.any(Number),
        providerReadyMs: expect.any(Number),
        preparationMs: expect.any(Number),
        homeCheckMs: expect.any(Number),
        restoreMs: expect.any(Number),
        workspaceLayoutMs: expect.any(Number),
        "supervisor.createMs": 7,
      });
    } finally {
      await f.cleanup();
    }
  });

  it("logs the server's steps alone for a supervisor that reports none", async () => {
    const f = await fixture("stopped");
    try {
      f.provision.mockResolvedValueOnce(f.ref);
      await provisionComputer(f.deps, "computer", context, "bot");
      const fields = provisioned() ?? {};
      expect(fields).toHaveProperty("workspaceLayoutMs");
      expect(Object.keys(fields).filter((key) => key.startsWith("supervisor."))).toEqual([]);
    } finally {
      await f.cleanup();
    }
  });
});

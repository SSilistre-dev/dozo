import type { PortPreviewGrant } from "@rakazo/core/node/dozo-port-preview";
import { portPreviewHolder } from "@rakazo/core/node/dozo-port-preview";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ToolCall } from "./runs/tools/run-tool-gate.js";

// Runs on the branded tree: the Docker provider declares its port read through an anchored rule.
const target = vi.hoisted(() => vi.fn());
vi.mock("./dozo-port-target.js", () => ({ supervisorPortTarget: target }));

const {
  enterPortPreview,
  listPortPreviews,
  openPortPreview,
  openPortPreviewLabel,
  portPreviewForGrant,
  portPreviewOffered,
  previewPort,
  resolvePortPreview,
} = await import("./dozo-port-preview.js");

const ORIGIN = "https://*.preview.example.com";
const label = "abcdefghijklmnopqrstuvwxyz";

/** A database that answers each query by the first rule whose words it contains. */
function fakeDb(rules: Array<[string, unknown[] | (() => unknown[])]>) {
  const sql: string[] = [];
  const answer = (strings: TemplateStringsArray) => {
    const text = strings.join("?");
    sql.push(text);
    const rule = rules.find(([words]) => text.includes(words));
    const rows = rule?.[1];
    return Promise.resolve(typeof rows === "function" ? rows() : (rows ?? []));
  };
  const db = {
    sql,
    $queryRaw: vi.fn(answer),
    $executeRaw: vi.fn(async (strings: TemplateStringsArray) => {
      sql.push(strings.join("?"));
      return 1;
    }),
    $transaction: vi.fn(async (work: (tx: unknown) => unknown) => work(db)),
  };
  return db;
}
type FakeDb = ReturnType<typeof fakeDb>;
const asDb = (db: FakeDb) => db as never;

beforeEach(() => {
  vi.stubEnv("DOZO_PORT_PREVIEW_ORIGIN", ORIGIN);
  target.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("whether previews are offered", () => {
  it("only on a configured server, for a kind whose provider reads ports", () => {
    expect(portPreviewOffered("docker")).toBe(true);
    expect(portPreviewOffered("e2b")).toBe(false);
    expect(portPreviewOffered(undefined)).toBe(false);
    expect(portPreviewOffered("docker", {})).toBe(false);
  });

  it("turns the tool off for a run without its computer, a kind that cannot serve it, or with previews off", async () => {
    const { withoutCloudComputerTools } = await import("./dozo-no-computer.js");
    expect(withoutCloudComputerTools(new Set(), false, "docker").has("preview_port")).toBe(false);
    expect(withoutCloudComputerTools(new Set(), "plan", "docker").has("preview_port")).toBe(true);
    expect(withoutCloudComputerTools(new Set(), false, "e2b").has("preview_port")).toBe(true);
    expect(withoutCloudComputerTools(new Set(), false).has("preview_port")).toBe(true);
    vi.stubEnv("DOZO_PORT_PREVIEW_ORIGIN", "");
    expect(withoutCloudComputerTools(new Set(), false, "docker").has("preview_port")).toBe(true);
  });
});

function toolRun(computer: Record<string, unknown> | null) {
  const findUnique = vi.fn(async () => computer);
  const db = fakeDb([
    ["SELECT label, port FROM dozo_port_previews", []],
    ["INSERT INTO dozo_port_previews", [{ label }]],
  ]);
  const ctx = {
    deps: { prisma: { ...db, computer: { findUnique } } },
    computer: { stored: { id: "computer" } },
    run: { spaceId: "space" },
    bot: { id: "bot" },
  } as unknown as RunContext;
  const finish = vi.fn(async (result: unknown) => result);
  const call = (args: Record<string, unknown>) => ({ args, finish }) as unknown as ToolCall;
  return { ctx, call, db, findUnique };
}
const running = {
  id: "computer",
  kind: "docker",
  state: "running",
  providerRef: "container",
  homeKey: "bot",
  spaceId: "space",
};

describe("preview_port", () => {
  it("keeps a port the computer serves from outside", async () => {
    target.mockResolvedValue({ state: "open", hostname: "10.214.0.2" });
    const { ctx, call, db } = toolRun(running);
    await expect(previewPort(ctx, call({ port: 3000 }))).resolves.toEqual({
      port: 3000,
      opened: true,
    });
    expect(target).toHaveBeenCalledWith(
      { providerRef: "container", homeKey: "bot", spaceId: "space" },
      3000,
    );
    expect(db.sql.some((text) => text.includes("INSERT INTO dozo_port_previews"))).toBe(true);
  });

  it.each([
    ["loopback", /listens on 127\.0\.0\.1 only/],
    ["closed", /Nothing listens on port 3000/],
    ["reserved", /belongs to the computer itself/],
    ["stopped", /not running/],
  ])("tells the bot what to fix when the port is %s, and keeps nothing", async (state, error) => {
    target.mockResolvedValue({ state });
    const { ctx, call, db } = toolRun(running);
    const result = (await previewPort(ctx, call({ port: 3000 }))) as { error: string };
    expect(result.error).toMatch(error);
    expect(db.sql).toEqual([]);
  });

  it("refuses ports outside 1024 to 65535 without reading anything", async () => {
    const { ctx, call, findUnique } = toolRun(running);
    for (const port of [80, 70000, "3000"])
      expect(await previewPort(ctx, call({ port }))).toEqual({
        error: "Use a port from 1024 to 65535.",
      });
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("never reaches a computer that is not running", async () => {
    for (const computer of [
      null,
      { ...running, state: "stopped" },
      { ...running, providerRef: null },
      { ...running, kind: "e2b" },
    ]) {
      const { ctx, call } = toolRun(computer);
      expect(await previewPort(ctx, call({ port: 3000 }))).toMatchObject({
        error: expect.stringMatching(/not running/),
      });
    }
    expect(target).not.toHaveBeenCalled();
  });

  it("is unavailable on a server with previews off", async () => {
    vi.stubEnv("DOZO_PORT_PREVIEW_ORIGIN", "");
    const { ctx, call } = toolRun(running);
    expect(await previewPort(ctx, call({ port: 3000 }))).toMatchObject({
      error: expect.any(String),
    });
    expect(target).not.toHaveBeenCalled();
  });

  it("says when the bot has used all its preview ports, or the computer stopped meanwhile", async () => {
    target.mockResolvedValue({ state: "open", hostname: "10.214.0.2" });
    const full = toolRun(running);
    full.db.$queryRaw.mockImplementationOnce(async () =>
      [3001, 3002, 3003, 3004, 3005].map((port) => ({ label: `l${port}`, port })),
    );
    expect(await previewPort(full.ctx, full.call({ port: 3000 }))).toMatchObject({
      error: expect.stringMatching(/already have 5 ports/),
    });
    const stopped = toolRun(running);
    stopped.db.$queryRaw.mockImplementation(async () => []);
    expect(await previewPort(stopped.ctx, stopped.call({ port: 3000 }))).toMatchObject({
      error: expect.stringMatching(/not running/),
    });
  });
});

describe("opening a port for preview", () => {
  const input = { spaceId: "space", botId: "bot", computerId: "computer", port: 3000 };

  it("keeps the label of a port already open on this boot", async () => {
    const db = fakeDb([
      ["SELECT label, port FROM dozo_port_previews", [{ label: "kept", port: 3000 }]],
    ]);
    await expect(openPortPreview(asDb(db), input)).resolves.toEqual({ label: "kept" });
    expect(db.sql[0]).toContain("pg_advisory_xact_lock");
    expect(db.sql[1]).toContain(`SET "closedAt" = CURRENT_TIMESTAMP`);
    expect(db.sql.some((text) => text.includes("INSERT"))).toBe(false);
  });
});

describe("reading previews", () => {
  it("lists the open ports and finds one label", async () => {
    const db = fakeDb([
      ["SELECT p.port FROM", [{ port: 3000 }, { port: 5173 }]],
      ["SELECT p.label FROM", [{ label }]],
    ]);
    await expect(listPortPreviews(asDb(db), { spaceId: "space", botId: "bot" })).resolves.toEqual([
      3000, 5173,
    ]);
    await expect(
      openPortPreviewLabel(asDb(db), {
        spaceId: "space",
        botId: "bot",
        computerId: "computer",
        port: 3000,
      }),
    ).resolves.toBe(label);
    await expect(
      openPortPreviewLabel(asDb(fakeDb([])), {
        spaceId: "space",
        botId: "bot",
        computerId: "computer",
        port: 3000,
      }),
    ).resolves.toBeNull();
  });
});

const grant: PortPreviewGrant = {
  userId: "user",
  spaceId: "space",
  botId: "bot",
  label,
  port: 3000,
  computerId: "computer",
  botGeneration: 1,
  computerGeneration: 2,
  bindHash: "b".repeat(64),
  path: "/",
  nonce: "nonce",
  expiresAt: Date.now() + 60_000,
};

describe("finding what a grant names", () => {
  it("reads the open preview on the current boot, or nothing", async () => {
    const row = {
      spaceId: "space",
      botId: "bot",
      computerId: "computer",
      port: 3000,
      botGeneration: 1,
      computerGeneration: 2,
    };
    await expect(
      portPreviewForGrant(asDb(fakeDb([["FROM dozo_port_previews p", [row]]])), label),
    ).resolves.toEqual(row);
    await expect(portPreviewForGrant(asDb(fakeDb([])), label)).resolves.toBeNull();
  });
});

describe("entering a preview", () => {
  const preview = (state: string, current: boolean) => [{ id: "preview", state, current }];

  it("makes a session once from a grant everything still agrees with", async () => {
    const db = fakeDb([
      ["FROM dozo_port_previews p", preview("running", true)],
      ["INSERT INTO dozo_port_preview_sessions", [{ tokenHash: "hash" }]],
    ]);
    await expect(enterPortPreview(asDb(db), grant, "hash")).resolves.toBe("created");
    // Spent sessions of the preview go first, their nonces with them.
    expect(db.sql.some((text) => text.includes(`DELETE FROM dozo_port_preview_sessions`))).toBe(
      true,
    );
    const used = fakeDb([["FROM dozo_port_previews p", preview("running", true)]]);
    await expect(enterPortPreview(asDb(used), grant, "hash")).resolves.toBe("used");
  });

  it("refuses a grant the database no longer agrees with, and uses no grant on a sleeping computer", async () => {
    await expect(enterPortPreview(asDb(fakeDb([])), grant, "hash")).resolves.toBe("refused");
    const restarted = fakeDb([["FROM dozo_port_previews p", preview("running", false)]]);
    await expect(enterPortPreview(asDb(restarted), grant, "hash")).resolves.toBe("refused");
    const asleep = fakeDb([["FROM dozo_port_previews p", preview("stopped", true)]]);
    await expect(enterPortPreview(asDb(asleep), grant, "hash")).resolves.toBe("asleep");
    expect(asleep.sql.some((text) => text.includes("INSERT"))).toBe(false);
  });
});

describe("resolving a preview request", () => {
  const session = (overrides: Record<string, unknown> = {}) => [
    {
      port: 3000,
      kind: "docker",
      state: "running",
      providerRef: "container",
      homeKey: "bot",
      spaceId: "space",
      userId: "user",
      current: true,
      ...overrides,
    },
  ];

  it("names the computer's address when the port answers from outside", async () => {
    target.mockResolvedValue({ state: "open", hostname: "10.214.0.2" });
    await expect(
      resolvePortPreview(
        asDb(fakeDb([["FROM dozo_port_preview_sessions", session()]])),
        label,
        "hash",
      ),
    ).resolves.toEqual({
      state: "open",
      target: {
        hostname: "10.214.0.2",
        port: 3000,
        container: "container",
        holder: portPreviewHolder("user"),
      },
    });
  });

  it("refuses a session the database no longer agrees with", async () => {
    await expect(resolvePortPreview(asDb(fakeDb([])), label, "hash")).resolves.toEqual({
      state: "refused",
    });
    const restarted = fakeDb([["FROM dozo_port_preview_sessions", session({ current: false })]]);
    await expect(resolvePortPreview(asDb(restarted), label, "hash")).resolves.toEqual({
      state: "refused",
    });
    const unserved = fakeDb([["FROM dozo_port_preview_sessions", session({ kind: "e2b" })]]);
    await expect(resolvePortPreview(asDb(unserved), label, "hash")).resolves.toEqual({
      state: "refused",
    });
  });

  it("answers asleep for a computer that is not running, without reading it", async () => {
    for (const row of [session({ state: "stopped" }), session({ providerRef: null })])
      await expect(
        resolvePortPreview(asDb(fakeDb([["FROM dozo_port_preview_sessions", row]])), label, "hash"),
      ).resolves.toEqual({
        state: "asleep",
      });
    expect(target).not.toHaveBeenCalled();
  });

  it("tells a server that stopped answering from a computer that went away", async () => {
    const db = () => asDb(fakeDb([["FROM dozo_port_preview_sessions", session()]]));
    for (const [state, expected] of [
      ["closed", "unreachable"],
      ["loopback", "unreachable"],
      ["stopped", "asleep"],
      ["unavailable", "asleep"],
    ]) {
      target.mockResolvedValueOnce({ state });
      await expect(resolvePortPreview(db(), label, "hash")).resolves.toEqual({ state: expected });
    }
  });
});

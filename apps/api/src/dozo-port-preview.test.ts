import type { PortPreviewOrigin } from "@rakazo/core/node/dozo-port-preview";
import {
  openPortPreviewGrant,
  PORT_PREVIEW_ENTER_ENDPOINT,
  PORT_PREVIEW_TARGET_ENDPOINT,
  parsePortPreviewOrigin,
  portPreviewTokenHash,
  sealPortPreviewGrant,
} from "@rakazo/core/node/dozo-port-preview";
import { IsolationError } from "@rakazo/db";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const adapters = vi.hoisted(() => ({
  enterPortPreview: vi.fn(),
  listPortPreviews: vi.fn(),
  openPortPreviewLabel: vi.fn(),
  portTargetReader: vi.fn(),
  resolvePortPreview: vi.fn(),
}));
vi.mock("@rakazo/adapters", () => adapters);

const {
  dozoPortPreviewRoutes,
  listPortPreviewPorts,
  mountDozoPortPreview,
  openPortPreviewAddress,
  PORT_PREVIEW_OPENS_PER_MINUTE,
  PORT_PREVIEW_REFUSALS_PER_MINUTE,
  portPreviewOriginGuard,
  refusalWindow,
} = await import("./dozo-port-preview.js");

const SECRET = "s".repeat(32);
const origin = parsePortPreviewOrigin("https://*.preview.example.com")!;
const label = "abcdefghijklmnopqrstuvwxyz";
const actor = { userId: "user", spaceId: "space" } as never;

function routerContext(bot: Record<string, unknown> | null) {
  return {
    deps: { env: { screenProxySecret: SECRET }, prisma: {} },
    repos: {
      getBot: vi.fn(async () => {
        if (!bot) throw new IsolationError();
        return bot;
      }),
    },
  } as never;
}
const runningBot = {
  id: "bot",
  screenGeneration: 4,
  computer: {
    id: "computer",
    kind: "docker",
    state: "running",
    providerRef: "c",
    screenGeneration: 7,
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  adapters.portTargetReader.mockImplementation((kind: string) =>
    kind === "docker" ? vi.fn() : undefined,
  );
});
afterEach(() => vi.unstubAllEnvs());

describe("opening a preview address", () => {
  it("seals a single-use grant naming the caller, the bot, its port and its computer", async () => {
    adapters.openPortPreviewLabel.mockResolvedValue(label);
    const url = await openPortPreviewAddress(
      routerContext(runningBot),
      actor,
      { botId: "bot", port: 3000 },
      origin,
    );
    const parsed = new URL(url!);
    expect(`${parsed.origin}${parsed.pathname}`).toBe(
      `https://${label}.preview.example.com/__dozo/enter`,
    );
    expect(openPortPreviewGrant(SECRET, parsed.searchParams.get("g"))).toMatchObject({
      userId: "user",
      spaceId: "space",
      botId: "bot",
      label,
      port: 3000,
      computerId: "computer",
      botGeneration: 4,
      computerGeneration: 7,
    });
    expect(adapters.openPortPreviewLabel).toHaveBeenCalledWith(
      {},
      { spaceId: "space", botId: "bot", computerId: "computer", port: 3000 },
    );
  });

  it("gives none for a port the bot did not open, a computer that is not running, or previews off", async () => {
    adapters.openPortPreviewLabel.mockResolvedValue(null);
    const input = { botId: "bot", port: 3000 };
    expect(
      await openPortPreviewAddress(routerContext(runningBot), actor, input, origin),
    ).toBeNull();
    adapters.openPortPreviewLabel.mockResolvedValue(label);
    for (const computer of [
      null,
      { ...runningBot.computer, state: "stopped" },
      { ...runningBot.computer, kind: "e2b" },
    ])
      expect(
        await openPortPreviewAddress(
          routerContext({ ...runningBot, computer }),
          actor,
          input,
          origin,
        ),
      ).toBeNull();
    expect(await openPortPreviewAddress(routerContext(runningBot), actor, input, null)).toBeNull();
  });

  it("refuses a bot of another Space as the screen does", async () => {
    await expect(
      openPortPreviewAddress(routerContext(null), actor, { botId: "bot", port: 3000 }, origin),
    ).rejects.toBeInstanceOf(IsolationError);
  });

  it("lists the ports only where previews are on and the computer serves them", async () => {
    adapters.listPortPreviews.mockResolvedValue([3000]);
    expect(await listPortPreviewPorts(routerContext(runningBot), actor, "bot", origin)).toEqual([
      3000,
    ]);
    expect(await listPortPreviewPorts(routerContext(runningBot), actor, "bot", null)).toEqual([]);
    expect(
      await listPortPreviewPorts(
        routerContext({ ...runningBot, computer: null }),
        actor,
        "bot",
        origin,
      ),
    ).toEqual([]);
  });

  it("answers both procedures through the signed-in router", async () => {
    vi.stubEnv("DOZO_PORT_PREVIEW_ORIGIN", "https://*.preview.example.com");
    adapters.listPortPreviews.mockResolvedValue([5173]);
    adapters.openPortPreviewLabel.mockResolvedValue(label);
    const handler = (run: unknown) => ({ handler: (fn: unknown) => ({ run, fn }) });
    const ctx = {
      ...(routerContext(runningBot) as object),
      authed: { dozoPortPreview: { list: handler("list"), open: handler("open") } },
    } as never;
    const routes = dozoPortPreviewRoutes(ctx).dozoPortPreview as unknown as Record<
      string,
      { fn: (options: unknown) => Promise<unknown> }
    >;
    await expect(routes.list!.fn({ context: { actor }, input: { botId: "bot" } })).resolves.toEqual(
      { ports: [5173] },
    );
    await expect(
      routes.open!.fn({ context: { actor }, input: { botId: "bot", port: 5173 } }),
    ).resolves.toEqual({
      url: expect.stringMatching(
        /^https:\/\/abcdefghijklmnopqrstuvwxyz\.preview\.example\.com\/__dozo\/enter\?g=/,
      ),
    });
  });

  it("lets one person open only so many previews a minute", async () => {
    vi.stubEnv("DOZO_PORT_PREVIEW_ORIGIN", "https://*.preview.example.com");
    adapters.openPortPreviewLabel.mockResolvedValue(label);
    const handler = () => ({ handler: (fn: unknown) => ({ fn }) });
    const ctx = {
      ...(routerContext(runningBot) as object),
      authed: { dozoPortPreview: { list: handler(), open: handler() } },
    } as never;
    const open = (
      dozoPortPreviewRoutes(ctx).dozoPortPreview as unknown as Record<
        string,
        { fn: (options: unknown) => Promise<unknown> }
      >
    ).open!;
    const call = () => open.fn({ context: { actor }, input: { botId: "bot", port: 3000 } });
    for (let i = 0; i < PORT_PREVIEW_OPENS_PER_MINUTE; i++) await call();
    await expect(call()).rejects.toMatchObject({ kind: "TOO_MANY_REQUESTS" });
  });
});

describe("the web server's questions", () => {
  const prisma = {} as never;
  function app(withOrigin: PortPreviewOrigin | null = origin) {
    const app = new Hono();
    mountDozoPortPreview(app, prisma, SECRET, withOrigin);
    return app;
  }
  const post = (a: Hono, path: string, body: unknown, secret = SECRET) =>
    a.request(path, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const grant = () =>
    sealPortPreviewGrant(SECRET, {
      userId: "user",
      spaceId: "space",
      botId: "bot",
      label,
      port: 3000,
      computerId: "computer",
      botGeneration: 1,
      computerGeneration: 2,
    });

  it("turns a grant into a session token whose hash alone is stored", async () => {
    adapters.enterPortPreview.mockResolvedValue("created");
    const res = await post(app(), PORT_PREVIEW_ENTER_ENDPOINT, { label, grant: grant() });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { token } = (await res.json()) as { token: string };
    expect(adapters.enterPortPreview.mock.calls[0]?.[2]).toBe(portPreviewTokenHash(token));
  });

  it("refuses a grant used before, for another label, forged, or from anyone but the web server", async () => {
    adapters.enterPortPreview.mockResolvedValue("used");
    expect((await post(app(), PORT_PREVIEW_ENTER_ENDPOINT, { label, grant: grant() })).status).toBe(
      403,
    );
    const other = { label: "bcdefghijklmnopqrstuvwxyza", grant: grant() };
    expect((await post(app(), PORT_PREVIEW_ENTER_ENDPOINT, other)).status).toBe(403);
    expect(
      (await post(app(), PORT_PREVIEW_ENTER_ENDPOINT, { label, grant: "forged" })).status,
    ).toBe(403);
    expect(
      (await post(app(), PORT_PREVIEW_ENTER_ENDPOINT, { label, grant: grant() }, "wrong")).status,
    ).toBe(403);
    expect(adapters.enterPortPreview).toHaveBeenCalledOnce();
  });

  it("answers 503 for a sleeping computer", async () => {
    adapters.enterPortPreview.mockResolvedValue("asleep");
    expect((await post(app(), PORT_PREVIEW_ENTER_ENDPOINT, { label, grant: grant() })).status).toBe(
      503,
    );
  });

  it("names where a session's request goes, and what stops it", async () => {
    const token = "t".repeat(43);
    adapters.resolvePortPreview.mockResolvedValueOnce({
      state: "open",
      target: { hostname: "10.214.0.2", port: 3000 },
    });
    const res = await post(app(), PORT_PREVIEW_TARGET_ENDPOINT, { label, token });
    expect(await res.json()).toEqual({ hostname: "10.214.0.2", port: 3000 });
    expect(adapters.resolvePortPreview).toHaveBeenCalledWith(
      prisma,
      label,
      portPreviewTokenHash(token),
    );
    for (const [state, status] of [
      ["asleep", 503],
      ["unreachable", 502],
      ["refused", 403],
    ] as const) {
      adapters.resolvePortPreview.mockResolvedValueOnce({ state });
      expect((await post(app(), PORT_PREVIEW_TARGET_ENDPOINT, { label, token })).status).toBe(
        status,
      );
    }
  });

  it("refuses a body that is not JSON, or no credentials at all", async () => {
    const raw = (path: string, headers: Record<string, string>) =>
      app().request(path, { method: "POST", headers, body: "{" });
    const auth = { authorization: `Bearer ${SECRET}` };
    expect((await raw(PORT_PREVIEW_ENTER_ENDPOINT, auth)).status).toBe(403);
    expect((await raw(PORT_PREVIEW_TARGET_ENDPOINT, auth)).status).toBe(403);
    expect((await raw(PORT_PREVIEW_TARGET_ENDPOINT, {})).status).toBe(403);
    expect(adapters.resolvePortPreview).not.toHaveBeenCalled();
  });

  it("stops looking up a label that keeps drawing refusals, and no other", async () => {
    adapters.resolvePortPreview.mockResolvedValue({ state: "refused" });
    const a = app();
    const token = "t".repeat(43);
    for (let i = 0; i < PORT_PREVIEW_REFUSALS_PER_MINUTE; i++)
      expect((await post(a, PORT_PREVIEW_TARGET_ENDPOINT, { label, token })).status).toBe(403);
    expect((await post(a, PORT_PREVIEW_TARGET_ENDPOINT, { label, token })).status).toBe(429);
    expect((await post(a, PORT_PREVIEW_ENTER_ENDPOINT, { label, grant: grant() })).status).toBe(
      429,
    );
    expect(adapters.resolvePortPreview).toHaveBeenCalledTimes(PORT_PREVIEW_REFUSALS_PER_MINUTE);
    const other = "bcdefghijklmnopqrstuvwxyza";
    expect((await post(a, PORT_PREVIEW_TARGET_ENDPOINT, { label: other, token })).status).toBe(403);
  });

  it("starts the refusal count over after its window", () => {
    let now = 0;
    const window = refusalWindow(2, 1_000, () => now);
    window.note("l");
    window.note("l");
    expect(window.full("l")).toBe(true);
    now = 1_000;
    expect(window.full("l")).toBe(false);
    window.note("l");
    expect(window.full("l")).toBe(false);
  });

  it("asks nothing for a malformed label or token, or from anyone but the web server", async () => {
    const token = "t".repeat(43);
    for (const body of [{ label: "x", token }, { label, token: "short" }, null])
      expect((await post(app(), PORT_PREVIEW_TARGET_ENDPOINT, body)).status).toBe(403);
    expect((await post(app(), PORT_PREVIEW_TARGET_ENDPOINT, { label, token }, "")).status).toBe(
      403,
    );
    expect(adapters.resolvePortPreview).not.toHaveBeenCalled();
  });

  it("does not exist while previews are off", async () => {
    expect(
      (await post(app(null), PORT_PREVIEW_TARGET_ENDPOINT, { label, token: "t".repeat(43) }))
        .status,
    ).toBe(404);
    expect(
      (await post(app(null), PORT_PREVIEW_ENTER_ENDPOINT, { label, grant: grant() })).status,
    ).toBe(404);
  });
});

describe("the app refuses what a preview sends", () => {
  function app(withOrigin: PortPreviewOrigin | null = origin) {
    const app = new Hono();
    app.use("*", portPreviewOriginGuard(withOrigin));
    app.all("*", (c) => c.text("reached"));
    return app;
  }
  const preview = `https://${label}.preview.example.com`;

  it.each([
    ["/rpc/threads/send", "POST"],
    ["/rpc/notifications/subscribe", "GET"],
    ["/api/auth/sign-in/email", "POST"],
    ["/api/auth/passkey/verify-authentication", "POST"],
    ["/api/auth/passkey/generate-authenticate-options", "GET"],
    ["/api/monitoring/tunnel", "POST"],
    ["/api/account/import", "POST"],
    ["/api/user-devices/device", "DELETE"],
    ["/api/uploads", "PUT"],
  ])("refuses %s %s from a preview origin", async (path, method) => {
    const res = await app().request(path, { method, headers: { origin: preview } });
    expect(res.status).toBe(403);
  });

  it("refuses a same-site request whose origin a redirect hid", async () => {
    const res = await app().request("/rpc/x", {
      method: "POST",
      headers: { origin: "null", "sec-fetch-site": "same-site" },
    });
    expect(res.status).toBe(403);
  });

  it.each([
    [
      "an image",
      { "sec-fetch-site": "same-site", "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" },
    ],
    [
      "a script",
      { "sec-fetch-site": "same-site", "sec-fetch-mode": "no-cors", "sec-fetch-dest": "script" },
    ],
    [
      "a frame",
      { "sec-fetch-site": "same-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" },
    ],
    [
      "a fetch",
      { "sec-fetch-site": "same-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" },
    ],
  ])(
    "refuses %s another page of the site loads without naming its origin",
    async (_kind, headers) => {
      for (const path of ["/api/auth/callback/x?code=1&state=2", "/api/billing/return", "/rpc/x"])
        expect((await app().request(path, { headers })).status, path).toBe(403);
    },
  );

  it("lets the app's own requests, top-level pages and requests that name no site through", async () => {
    const requests: Record<string, string>[] = [
      { origin: "https://example.com" },
      {},
      { origin: "null", "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" },
      { "sec-fetch-site": "same-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
      {
        "sec-fetch-site": "cross-site",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      },
    ];
    for (const headers of requests)
      expect((await app().request("/rpc/x", { method: "POST", headers })).status).toBe(200);
  });

  it("adds nothing while previews are off", async () => {
    expect(
      (await app(null).request("/rpc/x", { method: "POST", headers: { origin: preview } })).status,
    ).toBe(200);
  });
});

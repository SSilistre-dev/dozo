import type { PortPreviewOrigin } from "@rakazo/core/node/dozo-port-preview";
import {
  openPortPreviewGrant,
  PORT_PREVIEW_APP_ENTER_PATH,
  PORT_PREVIEW_ENTER_ENDPOINT,
  PORT_PREVIEW_TARGET_ENDPOINT,
  parsePortPreviewOrigin,
  portPreviewBindHash,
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
  portPreviewForGrant: vi.fn(),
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
  it("gives the preview's own address, which carries no grant", async () => {
    adapters.openPortPreviewLabel.mockResolvedValue(label);
    const url = await openPortPreviewAddress(
      routerContext(runningBot),
      actor,
      { botId: "bot", port: 3000 },
      origin,
    );
    expect(url).toBe(`https://${label}.preview.example.com/`);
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
      url: `https://${label}.preview.example.com/`,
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
  const BIND = "b".repeat(43);
  const sessionActor = vi.fn();
  function app(withOrigin: PortPreviewOrigin | null = origin) {
    const app = new Hono();
    mountDozoPortPreview(app, prisma, SECRET, sessionActor, withOrigin);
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
      bindHash: portPreviewBindHash(BIND),
      path: "/page",
    });

  it("turns a grant into a session token whose hash alone is stored, and its way back", async () => {
    adapters.enterPortPreview.mockResolvedValue("created");
    const res = await post(app(), PORT_PREVIEW_ENTER_ENDPOINT, {
      label,
      grant: grant(),
      bind: BIND,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { token, path } = (await res.json()) as { token: string; path: string };
    expect(path).toBe("/page");
    expect(adapters.enterPortPreview.mock.calls[0]?.[2]).toBe(portPreviewTokenHash(token));
  });

  it("lets exactly one of two redemptions of the same grant at once through", async () => {
    // Single use as the database keeps it: the first session made from a nonce, and no other.
    const used = new Set<string>();
    adapters.enterPortPreview.mockImplementation(
      async (_db: unknown, opened: { nonce: string }) => {
        await Promise.resolve();
        if (used.has(opened.nonce)) return "used";
        used.add(opened.nonce);
        return "created";
      },
    );
    const a = app();
    const one = grant();
    const answers = await Promise.all([
      post(a, PORT_PREVIEW_ENTER_ENDPOINT, { label, grant: one, bind: BIND }),
      post(a, PORT_PREVIEW_ENTER_ENDPOINT, { label, grant: one, bind: BIND }),
    ]);
    expect(answers.map((res) => res.status).sort()).toEqual([200, 403]);
  });

  it("refuses a grant in a browser other than the one that went to the app for it", async () => {
    adapters.enterPortPreview.mockResolvedValue("created");
    for (const bind of ["c".repeat(43), undefined, "short"])
      expect(
        (await post(app(), PORT_PREVIEW_ENTER_ENDPOINT, { label, grant: grant(), bind })).status,
      ).toBe(403);
    expect(adapters.enterPortPreview).not.toHaveBeenCalled();
  });

  it("refuses a grant used before, for another label, forged, or from anyone but the web server", async () => {
    adapters.enterPortPreview.mockResolvedValue("used");
    expect(
      (await post(app(), PORT_PREVIEW_ENTER_ENDPOINT, { label, grant: grant(), bind: BIND }))
        .status,
    ).toBe(403);
    const other = { label: "bcdefghijklmnopqrstuvwxyza", grant: grant(), bind: BIND };
    expect((await post(app(), PORT_PREVIEW_ENTER_ENDPOINT, other)).status).toBe(403);
    expect(
      (await post(app(), PORT_PREVIEW_ENTER_ENDPOINT, { label, grant: "forged" })).status,
    ).toBe(403);
    expect(
      (
        await post(
          app(),
          PORT_PREVIEW_ENTER_ENDPOINT,
          { label, grant: grant(), bind: BIND },
          "wrong",
        )
      ).status,
    ).toBe(403);
    expect(adapters.enterPortPreview).toHaveBeenCalledOnce();
  });

  it("answers 503 for a sleeping computer", async () => {
    adapters.enterPortPreview.mockResolvedValue("asleep");
    expect(
      (await post(app(), PORT_PREVIEW_ENTER_ENDPOINT, { label, grant: grant(), bind: BIND }))
        .status,
    ).toBe(503);
  });

  describe("the app's own entry", () => {
    const H = portPreviewBindHash(BIND);
    const preview = {
      spaceId: "space",
      botId: "bot",
      computerId: "computer",
      port: 3000,
      botGeneration: 4,
      computerGeneration: 7,
    };
    const visit = (query: string, headers: Record<string, string> = {}) =>
      app().request(`${PORT_PREVIEW_APP_ENTER_PATH}?${query}`, { headers });
    const query = (extra: Record<string, string> = {}) =>
      new URLSearchParams({ label, h: H, p: "/page", ...extra }).toString();

    it("makes a grant with the visitor's own session and sends them back to that preview only", async () => {
      adapters.portPreviewForGrant.mockResolvedValue(preview);
      sessionActor.mockResolvedValue({ userId: "visitor", spaceId: "space" });
      const res = await visit(query(), { "sec-fetch-dest": "document" });
      expect(res.status).toBe(302);
      const location = new URL(res.headers.get("location")!);
      expect(`${location.origin}${location.pathname}`).toBe(
        `https://${label}.preview.example.com/__dozo/enter`,
      );
      expect(openPortPreviewGrant(SECRET, location.searchParams.get("g"))).toMatchObject({
        userId: "visitor",
        spaceId: "space",
        botId: "bot",
        label,
        port: 3000,
        botGeneration: 4,
        computerGeneration: 7,
        bindHash: H,
        path: "/page",
      });
      expect(sessionActor.mock.calls[0]?.[1]).toBe("space");
      expect(res.headers.get("cache-control")).toBe("no-store");
    });

    it("sends someone signed out, or not a member of the bot's Space, to the app's start", async () => {
      adapters.portPreviewForGrant.mockResolvedValue(preview);
      sessionActor.mockResolvedValue(null);
      const res = await visit(query());
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/");
    });

    it.each([
      ["a label that is not one", { label: "evil.test" }],
      ["a label nobody opened", {}],
      ["a bind that is not a hash", { h: "x" }],
    ])("goes nowhere but the app's start for %s", async (_case, extra) => {
      adapters.portPreviewForGrant.mockResolvedValue(null);
      sessionActor.mockResolvedValue({ userId: "visitor", spaceId: "space" });
      const res = await visit(query(extra));
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/");
    });

    it.each([
      ["a path to another site", "//evil.test/"],
      ["a full address", "https://evil.test/"],
      ["a backslash path", "/\\evil.test"],
      ["a control character", "/\u0001"],
      ["a delete character", "/\u007f"],
      ["a character past ASCII", "/\u20ac"],
      ["a path too long for a grant", `/${"a".repeat(1024)}`],
    ])("says plainly it cannot open %s, and makes no grant", async (_case, p) => {
      adapters.portPreviewForGrant.mockResolvedValue(preview);
      sessionActor.mockResolvedValue({ userId: "visitor", spaceId: "space" });
      const res = await visit(query({ p }));
      expect(res.status).toBe(400);
      expect(res.headers.get("location")).toBeNull();
      expect(sessionActor).not.toHaveBeenCalled();
    });

    it("makes no grant for an image, a frame or a fetch", async () => {
      adapters.portPreviewForGrant.mockResolvedValue(preview);
      sessionActor.mockResolvedValue({ userId: "visitor", spaceId: "space" });
      for (const dest of ["image", "iframe", "empty"])
        expect((await visit(query(), { "sec-fetch-dest": dest })).status).toBe(403);
      expect(sessionActor).not.toHaveBeenCalled();
    });

    it("limits how many grants one person is made a minute", async () => {
      adapters.portPreviewForGrant.mockResolvedValue(preview);
      sessionActor.mockResolvedValue({ userId: "visitor", spaceId: "space" });
      const a = app();
      for (let i = 0; i < PORT_PREVIEW_OPENS_PER_MINUTE; i++)
        expect((await a.request(`${PORT_PREVIEW_APP_ENTER_PATH}?${query()}`)).status).toBe(302);
      expect((await a.request(`${PORT_PREVIEW_APP_ENTER_PATH}?${query()}`)).status).toBe(429);
    });

    it("stops looking up a label that keeps naming nothing", async () => {
      adapters.portPreviewForGrant.mockResolvedValue(null);
      const a = app();
      for (let i = 0; i < PORT_PREVIEW_REFUSALS_PER_MINUTE; i++)
        await a.request(`${PORT_PREVIEW_APP_ENTER_PATH}?${query()}`);
      expect((await a.request(`${PORT_PREVIEW_APP_ENTER_PATH}?${query()}`)).status).toBe(429);
    });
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
    expect(
      (await post(a, PORT_PREVIEW_ENTER_ENDPOINT, { label, grant: grant(), bind: BIND })).status,
    ).toBe(429);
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
      (await post(app(null), PORT_PREVIEW_ENTER_ENDPOINT, { label, grant: grant(), bind: BIND }))
        .status,
    ).toBe(404);
  });
});

describe("the app refuses what a preview sends", () => {
  function app(withOrigin: PortPreviewOrigin | null = origin) {
    const app = new Hono();
    app.use("*", portPreviewOriginGuard("https://example.com", withOrigin, "https://site.example"));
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
      {
        "sec-fetch-site": "same-site",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
        referer: "https://site.example/pricing",
      },
      {
        "sec-fetch-site": "same-site",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
        referer: "https://example.com/app",
      },
      {
        "sec-fetch-site": "cross-site",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      },
    ];
    for (const headers of requests)
      expect((await app().request("/rpc/x", { method: "POST", headers })).status).toBe(200);
  });

  const page = (site: string, referer?: string) => ({
    "sec-fetch-site": site,
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
    ...(referer ? { referer } : {}),
  });
  const SIGN_IN_AND_STATE_PAGES = [
    "/api/auth/callback/x?code=c&state=s",
    "/api/auth/verify-email?token=t",
    "/api/auth/sign-in/social?provider=x",
    "/api/v1/billing/return?session=s",
    "/api/v1/messaging/install/slack/callback?code=c&state=s",
    "/api/meetings/calendar/oauth/callback?code=c&state=s",
    "/api/meetings/calendar/oauth/desktop?state=s",
    "/api/v1/integration-claims/confirm?token=t",
    "/api/v1/email/unsubscribe?token=t",
  ];

  it.each(SIGN_IN_AND_STATE_PAGES)(
    "refuses %s opened at the top by another page of the site that cannot be shown to be the app or its site",
    async (path) => {
      for (const referer of [undefined, `${preview}/x`, "https://other.example.com/", "not a url"])
        expect((await app().request(path, { headers: page("same-site", referer) })).status).toBe(
          403,
        );
    },
  );

  it.each(SIGN_IN_AND_STATE_PAGES)(
    "lets %s through from a provider, an email, a payment page or the marketing site",
    async (path) => {
      for (const headers of [
        page("cross-site", "https://provider.example/"),
        page("cross-site"),
        page("none"),
        page("same-site", "https://site.example/"),
        page("same-site", "https://example.com/settings"),
      ])
        expect((await app().request(path, { headers })).status).toBe(200);
    },
  );

  it("lets a preview send a visitor to the app's own entry, whose grant only that browser can use", async () => {
    const res = await app().request(`${PORT_PREVIEW_APP_ENTER_PATH}?label=x`, {
      headers: page("same-site", `${preview}/`),
    });
    expect(res.status).toBe(200);
  });

  it("adds nothing while previews are off", async () => {
    expect(
      (await app(null).request("/rpc/x", { method: "POST", headers: { origin: preview } })).status,
    ).toBe(200);
  });
});

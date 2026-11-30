import { EventEmitter } from "node:events";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import net from "node:net";
import { parsePortPreviewOrigin, portPreviewBindHash } from "@rakazo/core/node/dozo-port-preview";
import { flush } from "@rakazo/core/test-async";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const HOLDER = "a".repeat(32);

import {
  allowedSetCookie,
  attachPortPreviewProxy,
  forwardedRequestHeaders,
  isSiteCookieName,
  portPreviewOwns,
  previewResponseHeaders,
  previewToken,
  responseHead,
  upgradedFor,
  websocketAccept,
} from "./dozo-port-preview-proxy.js";

const LABEL = "abcdefghijklmnopqrstuvwxyz";
const HOST = `${LABEL}.preview.example.com`;
const OWN = `https://${HOST}`;
const TOKEN = "t".repeat(43);
const SECRET = "s".repeat(32);
const origin = parsePortPreviewOrigin("https://*.preview.example.com")!;

const servers: http.Server[] = [];
const sockets = new Set<Socket>();
async function listen(server: http.Server): Promise<number> {
  servers.push(server);
  // Upgraded sockets leave the server's own bookkeeping, so they are closed here.
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}
afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

/** The bot's server: echoes what it got, sets cookies, redirects, streams, and answers sockets. */
async function botServer() {
  const seen: Array<{ url?: string; headers: IncomingHttpHeaders; body: string }> = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      seen.push({ url: req.url, headers: req.headers, body });
      if (req.url === "/hang") return;
      if (req.url === "/stream") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("data: 1\n\n");
        return;
      }
      if (req.url === "/redirect") {
        res.writeHead(302, { location: `http://localhost:${port}/next` });
        return res.end();
      }
      if (req.url === "/redirect-root") {
        res.writeHead(302, { location: `http://localhost:${port}` });
        return res.end();
      }
      res.writeHead(200, {
        "content-type": "application/json",
        "content-security-policy": "default-src 'self'",
        "cache-control": "no-cache",
        "service-worker-allowed": "/",
        "clear-site-data": '"cookies"',
        "x-frame-options": "ALLOWALL",
        "set-cookie": [
          "app=1; Path=/; HttpOnly",
          "leak=1; Path=/; Domain=example.com",
          "__Secure-better-auth.session_token=forged; Path=/; Secure",
          "__Host-dozo-preview=forged; Path=/; Secure",
        ],
      });
      res.end(JSON.stringify({ url: req.url }));
    });
  });
  server.on("upgrade", (req, socket: Socket, head: Buffer) => {
    const entry = { url: req.url, headers: req.headers, body: head.toString() };
    seen.push(entry);
    // The proxy drops a bot that answers wrongly, which the bot sees as a reset.
    socket.on("error", () => socket.destroy());
    // What reaches the bot after its answer, which must be nothing when it did not switch.
    socket.on("data", (chunk) => {
      entry.body += chunk.toString();
    });
    if (req.url === "/ws-huge")
      return socket.write(`HTTP/1.1 101 OK\r\nX-Big: ${"x".repeat(70_000)}`);
    if (req.url === "/ws-bad") return socket.write("HTTP/1.1 101 OK\r\nbroken line\r\n\r\n");
    if (req.url === "/ws-200")
      return socket.write(
        "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2\r\nSet-Cookie: leak=1; Domain=example.com\r\nKeep-Alive: timeout=60\r\n\r\nok",
      );
    const accept =
      req.url === "/ws-wrong-accept"
        ? websocketAccept("someone else's key")
        : websocketAccept(String(req.headers["sec-websocket-key"]));
    const upgrade =
      req.url === "/ws-two-upgrades"
        ? "Upgrade: websocket\r\nUpgrade: websocket\r\n"
        : "Upgrade: websocket\r\n";
    const acceptLine = req.url === "/ws-no-accept" ? "" : `Sec-WebSocket-Accept: ${accept}\r\n`;
    const handshake = `HTTP/1.1 101 Switching Protocols\r\n${upgrade}Connection: Upgrade\r\n${acceptLine}Set-Cookie: ws=1; Path=/\r\nSet-Cookie: wsleak=1; Domain=example.com\r\n\r\n`;
    if (req.url === "/ws-split") {
      socket.write(handshake.slice(0, 20));
      setTimeout(() => socket.write(handshake.slice(20)), 20);
    } else socket.write(handshake);
    if (head.length) socket.write(head);
    if (["/ws-wrong-accept", "/ws-two-upgrades", "/ws-no-accept"].includes(String(req.url))) return;
    socket.on("data", (chunk) => socket.write(chunk));
  });
  const port = await listen(server);
  return { port, seen };
}

/** The API as the web server sees it: what it says about grants and sessions, settable per test. */
async function api(botPort: number) {
  const asked: Array<{ path?: string; body: Record<string, string>; authorization?: string }> = [];
  const state = {
    enter: 200,
    target: 200,
    targetPort: botPort,
    container: "computer-1",
    holder: HOLDER,
    delayMs: 0,
    body: undefined as string | undefined,
  };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      asked.push({
        path: req.url,
        body: JSON.parse(body),
        authorization: req.headers.authorization,
      });
      const status = req.url?.endsWith("/enter") ? state.enter : state.target;
      setTimeout(() => {
        res.writeHead(status, { "content-type": "application/json" });
        if (status !== 200) return res.end();
        res.end(
          state.body ??
            JSON.stringify(
              req.url?.endsWith("/enter")
                ? { token: TOKEN, path: "/page?x=1" }
                : {
                    hostname: "127.0.0.1",
                    port: state.targetPort,
                    container: state.container,
                    holder: state.holder,
                  },
            ),
        );
      }, state.delayMs);
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, asked, state };
}

/** The web server with only the proxy attached, and what reaches the rest of the chain. */
async function webServer(apiUrl: string, limits = {}) {
  const chain: Array<(req: IncomingMessage, res: ServerResponse, next: () => void) => void> = [];
  const server = http.createServer((req, res) => {
    const handler = chain[0];
    if (!handler) return res.end();
    // A response Node refuses to write, as a header with a character it will not send makes it.
    if (req.headers["x-test-unwritable"])
      res.writeHead = () => {
        throw Object.assign(new TypeError("Invalid character in header content"), {
          code: "ERR_INVALID_CHAR",
        });
      };
    handler(req, res, () => {
      res.writeHead(200).end("app");
    });
  });
  const log = { warn: vi.fn() };
  attachPortPreviewProxy(
    { middlewares: { use: (handler) => chain.push(handler) }, httpServer: server },
    { api: apiUrl, log, screenProxySecret: () => SECRET },
    origin,
    { recheckMs: 50, unconfirmedMs: 200, ...limits },
    "https://example.com",
  );
  const port = await listen(server);
  return { port, log, server };
}

function request(
  port: number,
  options: { path?: string; method?: string; headers?: Record<string, string>; body?: string } = {},
) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>(
    (resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path: options.path ?? "/",
          method: options.method ?? "GET",
          // A script's request unless a case says otherwise: only a page opened at the top is
          // ever sent to the app to sign in.
          headers: {
            host: HOST,
            cookie: `__Host-dozo-preview=${TOKEN}`,
            "sec-fetch-mode": "cors",
            ...options.headers,
          },
        },
        (res) => {
          let body = "";
          res.on("data", (chunk) => {
            body += chunk;
          });
          res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
        },
      );
      req.on("error", reject);
      req.end(options.body);
    },
  );
}

let bot: Awaited<ReturnType<typeof botServer>>;
let authority: Awaited<ReturnType<typeof api>>;
let web: Awaited<ReturnType<typeof webServer>>;
beforeEach(async () => {
  bot = await botServer();
  authority = await api(bot.port);
  web = await webServer(authority.url);
});

const BIND = "b".repeat(43);
const page = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

describe("entering a preview", () => {
  it("sends a visitor without a session to the app, with a bind cookie set in this browser first", async () => {
    const res = await request(web.port, { path: "/page?x=1", headers: { cookie: "", ...page } });
    expect(res.status).toBe(302);
    const location = new URL(String(res.headers.location));
    expect(`${location.origin}${location.pathname}`).toBe(
      "https://example.com/api/v1/dozo/port-preview/enter",
    );
    expect(location.searchParams.get("label")).toBe(LABEL);
    expect(location.searchParams.get("p")).toBe("/page?x=1");
    const [cookie] = [res.headers["set-cookie"]].flat();
    const bind = String(cookie).match(
      /^__Host-dozo-preview-bind=([A-Za-z0-9_-]{43}); Path=\/; Max-Age=300; Secure; HttpOnly; SameSite=Lax$/,
    )?.[1];
    expect(bind).toBeDefined();
    expect(location.searchParams.get("h")).toBe(portPreviewBindHash(bind!));
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(authority.asked).toEqual([]);
    expect(bot.seen).toEqual([]);
  });

  it("sends nothing but a page there: a script's request without a session is refused", async () => {
    expect((await request(web.port, { headers: { cookie: "" } })).status).toBe(403);
    const frame = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe", cookie: "" };
    expect((await request(web.port, { headers: frame })).status).toBe(403);
  });

  it("sends a visitor whose session was refused round to the app again", async () => {
    authority.state.target = 403;
    const res = await request(web.port, { headers: page });
    expect(res.status).toBe(302);
    expect(String(res.headers.location)).toMatch(
      /^https:\/\/example\.com\/api\/v1\/dozo\/port-preview\/enter\?/,
    );
  });

  it("trades the grant, beside its bind cookie, for the session cookie and sends the person on with no referrer", async () => {
    const res = await request(web.port, {
      path: "/__dozo/enter?g=grant",
      headers: { cookie: `__Host-dozo-preview-bind=${BIND}`, ...page },
    });
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe("/page?x=1");
    expect(res.headers["set-cookie"]).toEqual([
      `__Host-dozo-preview=${TOKEN}; Path=/; Max-Age=3600; Secure; HttpOnly; SameSite=Lax`,
      "__Host-dozo-preview-bind=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax",
    ]);
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(authority.asked).toEqual([
      {
        path: "/api/internal/dozo-port-preview/enter",
        body: { label: LABEL, grant: "grant", bind: BIND },
        authorization: `Bearer ${SECRET}`,
      },
    ]);
    expect(bot.seen).toEqual([]);
  });

  it("refuses a grant without its bind cookie, which another browser's grant always is", async () => {
    const res = await request(web.port, { path: "/__dozo/enter?g=grant", headers: { cookie: "" } });
    expect(res.status).toBe(403);
    expect(authority.asked).toEqual([]);
  });

  it("sends the person only to a path of the preview, whatever the API names", async () => {
    authority.state.body = JSON.stringify({ token: TOKEN, path: "//evil.test/" });
    const res = await request(web.port, {
      path: "/__dozo/enter?g=grant",
      headers: { cookie: `__Host-dozo-preview-bind=${BIND}` },
    });
    expect(res.headers.location).toBe("/");
  });

  it("never sends the person to a way back that is not a plain path", async () => {
    authority.state.body = JSON.stringify({ token: TOKEN, path: "/\u0001" });
    const res = await request(web.port, {
      path: "/__dozo/enter?g=grant",
      headers: { cookie: `__Host-dozo-preview-bind=${BIND}` },
    });
    expect(res.headers.location).toBe("/");
  });

  it("says plainly it cannot send a page with too long an address to the app", async () => {
    const res = await request(web.port, {
      path: `/${"a".repeat(1100)}`,
      headers: { cookie: "", ...page },
    });
    expect(res.status).toBe(414);
    expect(res.headers.location).toBeUndefined();
  });

  it("keeps serving when one request cannot be written, and lets nothing escape", async () => {
    const escaped = vi.fn();
    process.on("unhandledRejection", escaped);
    try {
      for (const path of ["/__dozo/enter?g=grant", "/page"])
        await request(web.port, {
          path,
          headers: {
            cookie: `__Host-dozo-preview-bind=${BIND}`,
            "x-test-unwritable": "1",
            ...page,
          },
        }).catch((error: Error) => error);
      await flush();
      expect(escaped).not.toHaveBeenCalled();
      expect((await request(web.port)).status).toBe(200);
      expect(web.log.warn).toHaveBeenCalledWith(
        "preview.port_proxy.request_failed",
        expect.objectContaining({ "error.code": "ERR_INVALID_CHAR" }),
      );
    } finally {
      process.off("unhandledRejection", escaped);
    }
  });

  it("refuses a used, expired or forged grant, and says when the computer sleeps", async () => {
    const bound = { cookie: `__Host-dozo-preview-bind=${BIND}` };
    authority.state.enter = 403;
    expect((await request(web.port, { path: "/__dozo/enter?g=used", headers: bound })).status).toBe(
      403,
    );
    authority.state.enter = 503;
    expect((await request(web.port, { path: "/__dozo/enter", headers: bound })).status).toBe(503);
    expect((await request(web.port, { path: "/__dozo/enter", method: "POST" })).status).toBe(405);
  });
});

describe("entering from elsewhere", () => {
  it("takes a bound grant however the browser came back, an app on another site included", async () => {
    for (const site of ["cross-site", "same-site", "none"]) {
      const res = await request(web.port, {
        path: "/__dozo/enter?g=grant",
        headers: { cookie: `__Host-dozo-preview-bind=${BIND}`, "sec-fetch-site": site },
      });
      expect(res.status, site).toBe(303);
    }
  });
});

describe("a preview request", () => {
  it("goes to the address the API names, with Host rewritten and nothing of ours or the CDN's", async () => {
    const res = await request(web.port, {
      path: "/page?x=1",
      headers: {
        cookie: `theme=dark; __Host-dozo-preview=${TOKEN}; __Host-dozo-other=1; __Secure-better-auth.session_token=s; better-auth.session_token=s; rakazo_last_sign_in=e; dozo_pending_verification=1; _ga=GA1; _gid=1; __cf_bm=x; _cfuvid=y`,
        "x-forwarded-for": "203.0.113.9",
        "x-forwarded-host": "evil.test",
        forwarded: "for=203.0.113.9",
        "x-real-ip": "203.0.113.9",
        "cf-connecting-ip": "203.0.113.9",
        "true-client-ip": "203.0.113.9",
        "cdn-loop": "cdn",
        origin: OWN,
        referer: `${OWN}/from`,
        "x-app": "kept",
      },
    });
    expect(res.status).toBe(200);
    const [seen] = bot.seen;
    expect(seen?.url).toBe("/page?x=1");
    expect(seen?.headers).toMatchObject({
      host: `localhost:${bot.port}`,
      cookie: "theme=dark",
      origin: `http://localhost:${bot.port}`,
      referer: `http://localhost:${bot.port}/from`,
      "x-app": "kept",
    });
    for (const name of [
      "x-forwarded-for",
      "x-forwarded-host",
      "forwarded",
      "x-real-ip",
      "cf-connecting-ip",
      "true-client-ip",
      "cdn-loop",
    ])
      expect(seen?.headers).not.toHaveProperty(name);
    expect(authority.asked[0]).toEqual({
      path: "/api/internal/dozo-port-preview/target",
      body: { label: LABEL, token: TOKEN },
      authorization: `Bearer ${SECRET}`,
    });
  });

  it("passes the app's own cookies but none with a Domain, ours, or the app's __Secure- names", async () => {
    const res = await request(web.port);
    expect(res.headers["set-cookie"]).toEqual(["app=1; Path=/; HttpOnly"]);
  });

  it("can never be framed or rewritten by a CDN, and drops the service worker scope", async () => {
    const res = await request(web.port);
    expect(res.headers["content-security-policy"]).toBe(
      "default-src 'self', frame-ancestors 'none'",
    );
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["cache-control"]).toBe("private, no-store, no-transform");
    expect(res.headers).not.toHaveProperty("service-worker-allowed");
    expect(res.headers).not.toHaveProperty("clear-site-data");
  });

  it("cannot be pointed anywhere by the browser", async () => {
    authority.state.targetPort = bot.port;
    for (const path of ["//169.254.169.254/latest/meta-data", "/?host=10.0.0.1:22"])
      await request(web.port, {
        path,
        headers: { "x-forwarded-host": "10.0.0.1", "x-target": "10.0.0.1:22" },
      });
    expect(bot.seen.map((seen) => seen.url)).toEqual([
      "//169.254.169.254/latest/meta-data",
      "/?host=10.0.0.1:22",
    ]);
    const absolute = await new Promise<string>((resolve) => {
      const socket = net.connect(web.port, "127.0.0.1", () =>
        socket.write(
          `GET http://169.254.169.254/ HTTP/1.1\r\nHost: ${HOST}\r\nCookie: __Host-dozo-preview=${TOKEN}\r\n\r\n`,
        ),
      );
      socket.once("data", (chunk) => {
        socket.destroy();
        resolve(chunk.toString("latin1"));
      });
    });
    expect(absolute).toMatch(/^HTTP\/1\.1 400/);
    expect(bot.seen).toHaveLength(2);
  });

  it("rewrites a redirect to the bot's own address onto the preview", async () => {
    const res = await request(web.port, { path: "/redirect" });
    expect(res.headers.location).toBe(`${OWN}/next`);
    expect((await request(web.port, { path: "/redirect-root" })).headers.location).toBe(`${OWN}/`);
  });

  it("asks the API at most once in a few seconds per session, and never reuses a no", async () => {
    await request(web.port);
    await request(web.port);
    expect(authority.asked).toHaveLength(1);
    authority.state.target = 403;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect((await request(web.port)).status).toBe(403);
    expect((await request(web.port)).status).toBe(403);
    expect(authority.asked).toHaveLength(3);
  });

  it.each([
    [403, 403],
    [503, 503],
    [502, 502],
    [500, 503],
  ])("answers %i from the API as %i without reaching the bot", async (answer, status) => {
    authority.state.target = answer;
    expect((await request(web.port)).status).toBe(status);
    expect(bot.seen).toEqual([]);
  });

  it("is refused without the preview cookie", async () => {
    expect((await request(web.port, { headers: { cookie: "other=1" } })).status).toBe(403);
    expect(authority.asked).toEqual([]);
  });

  it("refuses service worker scripts", async () => {
    expect(
      (await request(web.port, { path: "/sw.js", headers: { "service-worker": "script" } })).status,
    ).toBe(403);
    expect(bot.seen).toEqual([]);
  });

  it("refuses a write another page on the site sends, and takes the preview's own", async () => {
    const post = (headers: Record<string, string>) =>
      request(web.port, {
        method: "POST",
        headers: { "content-type": "text/plain", ...headers },
        body: "x",
      });
    expect(
      (await post({ origin: `https://bcdefghijklmnopqrstuvwxyza.preview.example.com` })).status,
    ).toBe(403);
    expect((await post({ origin: "https://example.com" })).status).toBe(403);
    expect((await post({ origin: OWN, "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await post({ origin: OWN, "sec-fetch-site": "same-origin" })).status).toBe(200);
    expect(bot.seen.map((seen) => seen.body)).toEqual(["x"]);
  });

  it("is opened from elsewhere on the site only as a page, never fetched or embedded from there", async () => {
    const from = (mode: string) =>
      request(web.port, { headers: { "sec-fetch-site": "same-site", "sec-fetch-mode": mode } });
    expect((await from("cors")).status).toBe(403);
    expect((await from("no-cors")).status).toBe(403);
    expect((await from("navigate")).status).toBe(200);
    expect(bot.seen).toHaveLength(1);
  });

  it("refuses a body over the limit, declared or streamed", async () => {
    const small = await webServer(authority.url, { maxBodyBytes: 8 });
    const declared = await request(small.port, {
      method: "PUT",
      headers: { "content-length": "20" },
      body: "x".repeat(20),
    });
    expect(declared.status).toBe(413);
    const streamed = await new Promise<number>((resolve) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: small.port,
          method: "PUT",
          path: "/",
          headers: {
            host: HOST,
            cookie: `__Host-dozo-preview=${TOKEN}`,
            "transfer-encoding": "chunked",
          },
        },
        (res) => resolve(res.statusCode ?? 0),
      );
      req.write("x".repeat(6));
      setTimeout(() => req.end("y".repeat(6)), 20);
    });
    expect(streamed).toBe(413);
  });

  it("holds at most so many connections per preview", async () => {
    const tight = await webServer(authority.url, { maxConnections: 2 });
    const hang = () => {
      const req = http.request({
        host: "127.0.0.1",
        port: tight.port,
        path: "/hang",
        headers: { host: HOST, cookie: `__Host-dozo-preview=${TOKEN}` },
      });
      req.on("error", () => {});
      req.end();
      return req;
    };
    const first = hang();
    hang();
    await vi.waitFor(() => expect(bot.seen.filter((seen) => seen.url === "/hang")).toHaveLength(2));
    expect((await request(tight.port)).status).toBe(429);
    first.destroy();
    await vi.waitFor(async () => expect((await request(tight.port)).status).toBe(200));
  });

  it("is unavailable while the API cannot be reached, and lets nobody in", async () => {
    const closed = http.createServer();
    const port = await listen(closed);
    await new Promise((resolve) => closed.close(resolve));
    servers.splice(servers.indexOf(closed), 1);
    const offline = await webServer(`http://127.0.0.1:${port}`);
    expect((await request(offline.port)).status).toBe(503);
    expect((await request(offline.port, { path: "/__dozo/enter?g=x" })).status).toBe(403);
    expect(bot.seen).toEqual([]);
  });

  it("takes nothing from an API answer it cannot read, or that names a public address", async () => {
    authority.state.body = "not json";
    expect((await request(web.port)).status).toBe(503);
    expect((await request(web.port, { path: "/__dozo/enter?g=x" })).status).toBe(403);
    authority.state.body = JSON.stringify({ hostname: "93.184.216.34", port: bot.port });
    expect((await request(web.port)).status).toBe(503);
    expect(bot.seen).toEqual([]);
  });

  it("drops a full cache of yeses, so each session simply asks again", async () => {
    const small = await webServer(authority.url, { cachedSessions: 1 });
    const other = "u".repeat(43);
    await request(small.port);
    await request(small.port, { headers: { cookie: `__Host-dozo-preview=${other}` } });
    await request(small.port);
    expect(authority.asked.map((asked) => asked.body.token)).toEqual([TOKEN, other, TOKEN]);
  });

  it("sends nothing on for a request the browser gave up on while the API was asked", async () => {
    authority.state.delayMs = 80;
    const req = http.request({
      host: "127.0.0.1",
      port: web.port,
      path: "/",
      headers: { host: HOST, cookie: `__Host-dozo-preview=${TOKEN}` },
    });
    req.on("error", () => {});
    req.end();
    setTimeout(() => req.destroy(), 20);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(authority.asked).toHaveLength(1);
    expect(bot.seen).toEqual([]);
  });

  it("ends a response that goes quiet, and one whose session is revoked while it streams", async () => {
    const quiet = await webServer(authority.url, { httpIdleMs: 50 });
    await expect(request(quiet.port, { path: "/hang" })).resolves.toMatchObject({ status: 502 });
    const streaming = new Promise<string>((resolve) => {
      http
        .request(
          {
            host: "127.0.0.1",
            port: web.port,
            path: "/stream",
            headers: { host: HOST, cookie: `__Host-dozo-preview=${TOKEN}` },
          },
          (res) => {
            res.on("data", () => {
              authority.state.target = 403;
            });
            res.on("error", () => resolve("ended"));
            res.on("close", () => resolve("ended"));
          },
        )
        .end();
    });
    await expect(streaming).resolves.toBe("ended");
  });

  it("fails alone when the bot's answer has a header Node will not send", async () => {
    await expect(request(web.port, { headers: { "x-test-unwritable": "1" } })).rejects.toThrow();
    expect(web.log.warn).toHaveBeenCalledWith(
      "preview.port_proxy.request_failed",
      expect.objectContaining({ "error.code": "ERR_INVALID_CHAR" }),
    );
    expect((await request(web.port)).status).toBe(200);
  });

  it("refuses a host on the preview domain without a valid label, never handing it to the app", async () => {
    const res = await request(web.port, { headers: { host: "not-a-label.preview.example.com" } });
    expect(res.status).toBe(404);
    expect(res.body).not.toBe("app");
    const socket = await openSocket(web.port, { Host: "x.preview.example.com" });
    expect(socket.head).toMatch(/^HTTP\/1\.1 404/);
    expect(authority.asked).toEqual([]);
  });

  it("holds at most so many connections per person, whatever the preview", async () => {
    const tight = await webServer(authority.url, { maxConnectionsPerPerson: 1 });
    const hanging = http.request({
      host: "127.0.0.1",
      port: tight.port,
      path: "/hang",
      headers: { host: HOST, cookie: `__Host-dozo-preview=${TOKEN}` },
    });
    hanging.on("error", () => {});
    hanging.end();
    await vi.waitFor(() => expect(bot.seen.some((seen) => seen.url === "/hang")).toBe(true));
    const other = "u".repeat(43);
    const res = await request(tight.port, { headers: { cookie: `__Host-dozo-preview=${other}` } });
    expect(res.status).toBe(429);
    hanging.destroy();
  });

  it("leaves every other host to the app", async () => {
    const res = await request(web.port, { headers: { host: "example.com" } });
    expect(res.body).toBe("app");
    expect(authority.asked).toEqual([]);
  });
});

/** Open a WebSocket through the proxy and return the socket and the handshake it answered. */
function openSocket(port: number, headers: Record<string, string> = {}, path = "/ws", early = "") {
  return new Promise<{ socket: Socket; head: string }>((resolve) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      const lines = [
        `GET ${path} HTTP/1.1`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        ...Object.entries({
          Host: HOST,
          Origin: OWN,
          Cookie: `__Host-dozo-preview=${TOKEN}`,
          ...headers,
        }).map(([name, value]) => `${name}: ${value}`),
      ];
      socket.write(`${lines.join("\r\n")}\r\n\r\n${early}`);
    });
    // The proxy closes refused sockets at once, which can reach the client as a reset.
    socket.on("error", () => socket.destroy());
    socket.once("data", (chunk) => resolve({ socket, head: chunk.toString("latin1") }));
    socket.once("close", () => resolve({ socket, head: "" }));
  });
}

describe("a preview WebSocket", () => {
  it("opens to the API's address with its handshake cookies filtered, and carries data both ways", async () => {
    const { socket, head } = await openSocket(web.port);
    expect(head).toMatch(/^HTTP\/1\.1 101/);
    expect(head).toContain("set-cookie: ws=1; Path=/");
    expect(head).not.toContain("wsleak");
    expect(bot.seen[0]?.headers).toMatchObject({
      host: `localhost:${bot.port}`,
      origin: `http://localhost:${bot.port}`,
    });
    expect(bot.seen[0]?.headers).not.toHaveProperty("cookie");
    const echoed = new Promise<string>((resolve) =>
      socket.once("data", (chunk) => resolve(chunk.toString())),
    );
    socket.write("ping");
    await expect(echoed).resolves.toBe("ping");
    socket.destroy();
  });

  it("is refused from any other origin, which would carry the cookie from elsewhere on the site", async () => {
    for (const origin of [
      "https://example.com",
      "https://bcdefghijklmnopqrstuvwxyza.preview.example.com",
    ]) {
      const { head } = await openSocket(web.port, { Origin: origin });
      expect(head).toMatch(/^HTTP\/1\.1 403/);
    }
    expect(bot.seen).toEqual([]);
  });

  it("is refused without the cookie or while the computer sleeps", async () => {
    const { head } = await openSocket(web.port, { Cookie: "other=1" });
    expect(head).toMatch(/^HTTP\/1\.1 403/);
    authority.state.target = 503;
    expect((await openSocket(web.port)).head).toMatch(/^HTTP\/1\.1 503/);
  });

  it("closes once its session is revoked: the person left, the computer slept or restarted", async () => {
    const { socket } = await openSocket(web.port);
    const closed = new Promise((resolve) => socket.once("close", resolve));
    authority.state.target = 403;
    await expect(closed).resolves.toBeDefined();
  });

  it("closes when the API no longer names the same address", async () => {
    const { socket } = await openSocket(web.port);
    const closed = new Promise((resolve) => socket.once("close", resolve));
    authority.state.targetPort = bot.port + 1;
    await expect(closed).resolves.toBeDefined();
  });

  it("rides out an API it cannot reach only for a short while", async () => {
    const { socket } = await openSocket(web.port);
    const closed = new Promise((resolve) => socket.once("close", resolve));
    authority.state.target = 500;
    await expect(closed).resolves.toBeDefined();
  });

  it("stays open while the API keeps saying yes", async () => {
    const { socket } = await openSocket(web.port);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const echoed = new Promise<string>((resolve) =>
      socket.once("data", (chunk) => resolve(chunk.toString())),
    );
    socket.write("still");
    await expect(echoed).resolves.toBe("still");
    expect(authority.asked.length).toBeGreaterThan(2);
    socket.destroy();
  });

  it("carries what the browser sent with the handshake, and a handshake that comes in pieces", async () => {
    const { socket, head } = await openSocket(web.port, {}, "/ws", "early");
    expect(head).toMatch(/^HTTP\/1\.1 101/);
    await vi.waitFor(() => expect(bot.seen[0]?.body).toBe("early"));
    socket.destroy();
    const split = await openSocket(web.port, {}, "/ws-split");
    expect(split.head).toMatch(/^HTTP\/1\.1 101/);
    split.socket.destroy();
  });

  it("never opens a tunnel when the bot does not switch: one answer, closed, nothing sent on", async () => {
    const { socket, head } = await openSocket(web.port, {}, "/ws-200", "SMUGGLED");
    expect(head).toMatch(/^HTTP\/1\.1 200 OK/);
    expect(head.toLowerCase()).toContain("connection: close");
    expect(head).not.toContain("leak=1");
    expect(head).not.toContain("ok");
    await new Promise((resolve) => socket.once("close", resolve));
    expect(bot.seen[0]?.body).toBe("");
  });

  it("refuses a switch with a missing or wrong accept, or a repeated Upgrade", async () => {
    for (const path of ["/ws-no-accept", "/ws-wrong-accept", "/ws-two-upgrades"]) {
      const { socket, head } = await openSocket(web.port, {}, path, "SMUGGLED");
      expect(head, path).toMatch(/^HTTP\/1\.1 502/);
      await new Promise((resolve) =>
        socket.destroyed ? resolve(null) : socket.once("close", resolve),
      );
    }
    expect(bot.seen.map((seen) => seen.body)).toEqual(["", "", ""]);
  });

  it("asks the API once per session however many sockets it has open", async () => {
    const sockets = await Promise.all([
      openSocket(web.port),
      openSocket(web.port),
      openSocket(web.port),
    ]);
    const before = authority.asked.length;
    await new Promise((resolve) => setTimeout(resolve, 300));
    // About one check every 50 ms for the three of them together, never three.
    expect(authority.asked.length - before).toBeLessThanOrEqual(8);
    for (const { socket } of sockets) socket.destroy();
  });

  it("closes when the address moves to another computer", async () => {
    const { socket } = await openSocket(web.port);
    const closed = new Promise((resolve) => socket.once("close", resolve));
    authority.state.container = "computer-2";
    await expect(closed).resolves.toBeDefined();
  });

  it("closes on a handshake from the bot that is too large or malformed", async () => {
    for (const path of ["/ws-huge", "/ws-bad"]) {
      const { socket, head } = await openSocket(web.port, {}, path);
      expect(head).toBe("");
      expect(socket.destroyed).toBe(true);
    }
  });

  it("closes when nothing listens at the address", async () => {
    const closed = http.createServer();
    authority.state.targetPort = await listen(closed);
    await new Promise((resolve) => closed.close(resolve));
    servers.splice(servers.indexOf(closed), 1);
    const { head } = await openSocket(web.port);
    expect(head).toBe("");
  });

  it("holds at most so many sockets per preview", async () => {
    const tight = await webServer(authority.url, { maxConnections: 1 });
    const { socket } = await openSocket(tight.port);
    expect((await openSocket(tight.port)).head).toMatch(/^HTTP\/1\.1 429/);
    socket.destroy();
  });

  it("opens nothing for a socket the browser dropped while the API was asked, or that it resets", async () => {
    authority.state.delayMs = 80;
    const socket = net.connect(web.port, "127.0.0.1", () => {
      socket.write(
        `GET /ws HTTP/1.1\r\nHost: ${HOST}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nOrigin: ${OWN}\r\nCookie: __Host-dozo-preview=${TOKEN}\r\n\r\n`,
      );
      setTimeout(() => socket.destroy(), 20);
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(bot.seen).toEqual([]);
    authority.state.delayMs = 0;
    const open = await openSocket(web.port);
    open.socket.resetAndDestroy();
    await vi.waitFor(() => expect(bot.seen).toHaveLength(1));
  });

  it("closes when quiet past the idle limit", async () => {
    const idle = await webServer(authority.url, { socketIdleMs: 50 });
    const { socket } = await openSocket(idle.port);
    await expect(new Promise((resolve) => socket.once("close", resolve))).resolves.toBeDefined();
  });

  it("fails alone when the answer to a socket cannot be written", async () => {
    const socket = Object.assign(new EventEmitter(), {
      end: () => {
        throw Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
      },
      destroy: vi.fn(),
    });
    web.server.emit("upgrade", { url: "/ws", headers: { host: HOST } }, socket, Buffer.alloc(0));
    await vi.waitFor(() => expect(socket.destroy).toHaveBeenCalledTimes(1));
    expect(web.log.warn).toHaveBeenCalledWith("preview.port_proxy.upgrade_failed", {
      "error.code": "EPIPE",
    });
  });

  it("leaves another host's upgrades alone", async () => {
    const socket = net.connect(web.port, "127.0.0.1", () =>
      socket.write(
        "GET /ws HTTP/1.1\r\nHost: example.com\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(socket.destroyed).toBe(false);
    socket.destroy();
    expect(authority.asked).toEqual([]);
  });
});

describe("header rules", () => {
  it("reads only a well-formed preview cookie", () => {
    expect(previewToken(`a=1; __Host-dozo-preview=${TOKEN}`)).toBe(TOKEN);
    expect(previewToken("__Host-dozo-preview=short")).toBeNull();
    expect(previewToken(undefined)).toBeNull();
  });

  it("keeps cookies without a Domain, prefix or our name", () => {
    expect(allowedSetCookie("a=1; Path=/; SameSite=Lax")).toBe(true);
    expect(allowedSetCookie("a=1; path=/; DOMAIN=.example.com")).toBe(false);
    expect(allowedSetCookie("__SECURE-x=1")).toBe(false);
    expect(allowedSetCookie("__host-dozo-preview=1")).toBe(false);
    expect(allowedSetCookie("=1")).toBe(false);
  });

  it("drops headers the request's Connection names", () => {
    const headers = forwardedRequestHeaders(
      { connection: "x-secret", "x-secret": "1", host: "h" },
      OWN,
      3000,
    );
    expect(headers).toEqual({ host: "localhost:3000" });
  });

  it("drops response headers its Connection names and leaves a foreign redirect alone", () => {
    const headers = previewResponseHeaders(
      { connection: "x-hop", "x-hop": "1", location: "https://elsewhere.test/", "alt-svc": "h3" },
      OWN,
      3000,
    );
    expect(headers).toMatchObject({ location: "https://elsewhere.test/" });
    expect(headers).not.toHaveProperty("x-hop");
    expect(headers).not.toHaveProperty("alt-svc");
  });

  it("takes a switch only with the one right accept value", () => {
    const key = "dGhlIHNhbXBsZSBub25jZQ==";
    const accept = websocketAccept(key);
    expect(accept).toBe("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    expect(upgradedFor(key, { upgrade: "websocket", "sec-websocket-accept": accept })).toBe(true);
    expect(
      upgradedFor(key, { upgrade: "websocket, websocket", "sec-websocket-accept": accept }),
    ).toBe(false);
    expect(
      upgradedFor(key, { upgrade: "websocket", "sec-websocket-accept": `${accept}, ${accept}` }),
    ).toBe(false);
    expect(upgradedFor(undefined, { upgrade: "websocket", "sec-websocket-accept": accept })).toBe(
      false,
    );
  });

  it("writes a refused answer that closes its connection and carries no body length", () => {
    const head = responseHead(
      200,
      { "content-length": "2", "set-cookie": ["a=1; Domain=x"] },
      OWN,
      3000,
      false,
    );
    expect(head).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
    expect(head).toContain("connection: close");
    expect(head).not.toContain("content-length");
    expect(head).not.toContain("a=1");
    expect(responseHead(599, {}, OWN, 3000, false)).toMatch(/^HTTP\/1\.1 599\r\n/);
  });

  it("names the site's own cookies, which the bot never gets", () => {
    for (const name of [
      "__Secure-better-auth.session_token",
      "better-auth.session_data",
      "rakazo_last_sign_in",
      "_ga_X",
      "__cf_bm",
      "__Host-dozo-preview",
    ])
      expect(isSiteCookieName(name), name).toBe(true);
    for (const name of ["theme", "session", "connect.sid", "app"])
      expect(isSiteCookieName(name), name).toBe(false);
  });

  it("knows a preview host by this process's setting", () => {
    expect(
      portPreviewOwns(
        { headers: { host: HOST } },
        { DOZO_PORT_PREVIEW_ORIGIN: "https://*.preview.example.com" },
      ),
    ).toBe(true);
    expect(portPreviewOwns({ headers: { host: HOST } }, {})).toBe(false);
    expect(
      portPreviewOwns(
        { headers: { host: "example.com" } },
        { DOZO_PORT_PREVIEW_ORIGIN: "https://*.preview.example.com" },
      ),
    ).toBe(false);
    expect(
      portPreviewOwns(
        { headers: { host: "anything.preview.example.com" } },
        { DOZO_PORT_PREVIEW_ORIGIN: "https://*.preview.example.com" },
      ),
    ).toBe(true);
  });
});

describe("without the app's origin", () => {
  it("refuses to start, since a visitor could not be sent anywhere to sign in", () => {
    const use = vi.fn();
    expect(() =>
      attachPortPreviewProxy(
        { middlewares: { use }, httpServer: null },
        { api: "http://api", log: { warn: vi.fn() }, screenProxySecret: () => SECRET },
        origin,
        undefined,
        "",
      ),
    ).toThrow(/WEB_ORIGIN/);
  });
});

describe("with previews off", () => {
  it("adds nothing to the web server", () => {
    const use = vi.fn();
    const on = vi.fn();
    attachPortPreviewProxy(
      { middlewares: { use }, httpServer: { on } },
      { api: "http://api", log: { warn: vi.fn() }, screenProxySecret: () => SECRET },
      null,
    );
    expect(use).not.toHaveBeenCalled();
    expect(on).not.toHaveBeenCalled();
  });
});

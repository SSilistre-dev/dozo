// Port previews: on a preview host (DOZO_PORT_PREVIEW_ORIGIN) the web server is only this proxy.
// No app page, no /api, no screen: every request is either the entry that turns a grant into the
// preview cookie, or a request to the bot's server at the address the API names.

import { createHash } from "node:crypto";
import type {
  IncomingHttpHeaders,
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from "node:http";
import http from "node:http";
import type net from "node:net";
import type { Duplex } from "node:stream";
import { Transform } from "node:stream";
import type { PortPreviewOrigin, PortPreviewTarget } from "@rakazo/core/node/dozo-port-preview";
import {
  isPortPreviewPath,
  isPortPreviewTarget,
  isPortPreviewToken,
  newPortPreviewToken,
  PORT_PREVIEW_APP_ENTER_PATH,
  PORT_PREVIEW_BIND_COOKIE,
  PORT_PREVIEW_BIND_TTL_MS,
  PORT_PREVIEW_COOKIE,
  PORT_PREVIEW_ENTER_ENDPOINT,
  PORT_PREVIEW_ENTER_PATH,
  PORT_PREVIEW_SESSION_TTL_MS,
  PORT_PREVIEW_TARGET_ENDPOINT,
  portPreviewBindHash,
  portPreviewHostLabel,
  portPreviewLabel,
  portPreviewOrigin,
  portPreviewUrl,
} from "@rakazo/core/node/dozo-port-preview";
import type { Logger } from "@rakazo/logging";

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
const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
/** What a CDN or proxy in front adds about the visitor; none of it is the bot's business. */
const VISITOR_HEADERS =
  /^(?:forwarded|via|x-forwarded-.*|x-real-ip|true-client-ip|x-client-ip|cdn-loop|cf-.*)$/;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export type Authorization =
  | { state: "open"; target: PortPreviewTarget }
  | { state: "refused" | "asleep" | "unreachable" | "unavailable" };

function connectionNamed(headers: IncomingHttpHeaders) {
  const named = new Set<string>();
  for (const name of (headers.connection ?? "").split(",")) named.add(name.trim().toLowerCase());
  return named;
}

/** The preview cookie's value (or another of ours, by name), or null. */
export function previewToken(
  cookie: string | undefined,
  name = PORT_PREVIEW_COOKIE,
): string | null {
  for (const pair of cookie?.split(";") ?? []) {
    const separator = pair.indexOf("=");
    if (separator > 0 && pair.slice(0, separator).trim() === name) {
      const value = pair.slice(separator + 1).trim();
      return isPortPreviewToken(value) ? value : null;
    }
  }
  return null;
}

function isOurCookieName(name: string) {
  return name.toLowerCase().startsWith("__host-dozo");
}

/**
 * Cookies the browser sends a preview that belong to the site, not to it: ours, the app's sign-in
 * and its other cookies, and what a CDN or analytics put on the parent domain. The browser does not
 * say which cookies are the preview's own host-only ones, so these are dropped by name.
 */
const SITE_COOKIE =
  /^(?:__host-dozo|__secure-|[^=]*\.(?:session_token|session_data|dont_remember)$|rakazo_|dozo_|__cf|_cf|cf_|_ga|_gid|_gcl)/i;

export function isSiteCookieName(name: string) {
  return SITE_COOKIE.test(name);
}

/** The request headers the bot's server sees: no proxy or visitor headers, and never our cookie. */
export function forwardedRequestHeaders(
  headers: IncomingHttpHeaders,
  ownOrigin: string,
  port: number,
): OutgoingHttpHeaders {
  const named = connectionNamed(headers);
  const local = `http://localhost:${port}`;
  const forwarded: OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(headers)) {
    const name = key.toLowerCase();
    if (
      value === undefined ||
      name === "host" ||
      name === "cookie" ||
      HOP_BY_HOP.has(name) ||
      named.has(name) ||
      VISITOR_HEADERS.test(name)
    )
      continue;
    forwarded[name] = value;
  }
  const cookies = (headers.cookie ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair && !isSiteCookieName(pair.split("=", 1)[0]!.trim()));
  if (cookies.length > 0) forwarded.cookie = cookies.join("; ");
  // Development servers check that a request comes from where they listen.
  if (forwarded.origin === ownOrigin) forwarded.origin = local;
  if (typeof forwarded.referer === "string" && forwarded.referer.startsWith(`${ownOrigin}/`))
    forwarded.referer = local + forwarded.referer.slice(ownOrigin.length);
  forwarded.host = `localhost:${port}`;
  return forwarded;
}

/**
 * Whether a cookie the bot's server sets may reach the browser: never one with a Domain (it would
 * reach the app and every other preview on the same site), and never one named like ours or with
 * the `__Secure-` prefix the app's own cookies carry.
 */
export function allowedSetCookie(value: string) {
  const [pair = "", ...attributes] = value.split(";");
  const name = pair.split("=", 1)[0]!.trim();
  return (
    name.length > 0 &&
    !isOurCookieName(name) &&
    !name.toLowerCase().startsWith("__secure-") &&
    !attributes.some((attribute) => /^\s*domain\s*=/i.test(attribute))
  );
}

/** The response headers the browser gets from the bot's server, with the preview's own rules. */
export function previewResponseHeaders(
  headers: IncomingHttpHeaders,
  ownOrigin: string,
  port: number,
  upgrade = false,
): OutgoingHttpHeaders {
  const named = upgrade ? new Set<string>() : connectionNamed(headers);
  const safe: Record<string, string | string[] | number> = {};
  for (const [key, value] of Object.entries(headers)) {
    const name = key.toLowerCase();
    const kept = upgrade && (name === "connection" || name === "upgrade");
    if (
      value === undefined ||
      (HOP_BY_HOP.has(name) && !kept) ||
      named.has(name) ||
      name === "service-worker-allowed" ||
      name === "alt-svc" ||
      // Its cookie clearing reaches the whole site, the app's sign-in included.
      name === "clear-site-data" ||
      name === "x-frame-options"
    )
      continue;
    safe[name] = value;
  }
  const cookies = [headers["set-cookie"] ?? []].flat().filter(allowedSetCookie);
  if (cookies.length > 0) safe["set-cookie"] = cookies;
  else delete safe["set-cookie"];
  const location = headers.location;
  if (typeof location === "string") {
    const local = location.match(
      /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d+)(\/.*)?$/i,
    );
    if (local && Number(local[1]) === port) safe.location = `${ownOrigin}${local[2] ?? "/"}`;
  }
  // Separate policies intersect, so the bot's own policy stays and cannot allow framing.
  safe["content-security-policy"] = [
    ...[headers["content-security-policy"] ?? []].flat(),
    "frame-ancestors 'none'",
  ];
  safe["x-frame-options"] = "DENY";
  // Signed-in content: no shared cache may keep it, whatever the bot or a CDN rule says, and a CDN
  // must not rewrite or inject into it.
  safe["cache-control"] = "private, no-store, no-transform";
  return safe;
}

/** The value a WebSocket server must answer a handshake key with. */
export function websocketAccept(key: string) {
  return createHash("sha1")
    .update(key + WEBSOCKET_GUID)
    .digest("base64");
}

/**
 * Whether the bot's server really switched to a WebSocket for this key: one Upgrade, one accept
 * value, and that value right. Anything else is never tunnelled.
 */
export function upgradedFor(key: string | undefined, headers: IncomingHttpHeaders) {
  return (
    typeof key === "string" &&
    key.length > 0 &&
    String(headers.upgrade).toLowerCase() === "websocket" &&
    headers["sec-websocket-accept"] === websocketAccept(key)
  );
}

/** A response head as raw text, with the preview's header rules. */
export function responseHead(
  status: number,
  headers: IncomingHttpHeaders,
  ownOrigin: string,
  port: number,
  upgrade: boolean,
) {
  const safe = previewResponseHeaders(headers, ownOrigin, port, upgrade);
  if (!upgrade) {
    safe.connection = "close";
    delete safe["content-length"];
  }
  const out = [`HTTP/1.1 ${status} ${http.STATUS_CODES[status] ?? ""}`.trimEnd()];
  for (const [name, value] of Object.entries(safe))
    for (const item of [value].flat()) out.push(`${name}: ${item}`);
  return `${out.join("\r\n")}\r\n\r\n`;
}

/**
 * Whether the preview itself sent this, or a person opened it. Every other page on the same site
 * (another preview, the app) would send it with this preview's Lax cookie attached: from there only
 * a link or a typed address opens the preview, and only the preview's own pages may write to it.
 */
export function sentByThisPreview(req: IncomingMessage, ownOrigin: string) {
  const site = req.headers["sec-fetch-site"];
  if (site === "same-site" && req.headers["sec-fetch-mode"] !== "navigate") return false;
  if (SAFE_METHODS.has(req.method!)) return true;
  const origin = req.headers.origin;
  return (
    (origin === undefined || origin === ownOrigin) && site !== "same-site" && site !== "cross-site"
  );
}

/** An API answer's JSON; one that cannot be read names nothing, so the request is not let through. */
async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

function writeRefusal(res: ServerResponse, status: number, body: string) {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": "frame-ancestors 'none'",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
  });
  res.end(body);
}

function refusalStatus(state: Exclude<Authorization["state"], "open">) {
  return state === "refused" ? 403 : state === "unreachable" ? 502 : 503;
}

/** A page the person opens at the top, which alone may be sent to the app to sign in. */
function topLevelPage(req: IncomingMessage) {
  const mode = req.headers["sec-fetch-mode"];
  const dest = req.headers["sec-fetch-dest"];
  return (
    (req.method === "GET" || req.method === "HEAD") &&
    (mode === undefined || mode === "navigate") &&
    (dest === undefined || dest === "document")
  );
}

const OWN_HEADERS = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "content-security-policy": "frame-ancestors 'none'",
  "x-frame-options": "DENY",
};

export interface PortPreviewProxyOptions {
  origin: PortPreviewOrigin;
  /** The app's own origin, where a visitor without a session gets a grant made. */
  appOrigin: string;
  api: string;
  secret: string;
  log: Pick<Logger, "warn">;
  /**
   * How long a yes from the API is reused for one session and how often open streams ask again
   * (recheckMs), and how long an open stream rides out an API it cannot reach (unconfirmedMs).
   */
  limits?: Partial<typeof PREVIEW_LIMITS>;
}

export function createPortPreviewProxy(options: PortPreviewProxyOptions) {
  const { origin, api, secret, log, appOrigin } = options;
  const limits = { ...PREVIEW_LIMITS, ...options.limits };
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
  const watched = new Map<
    string,
    { ends: Set<() => void>; timer: ReturnType<typeof setTimeout> }
  >();

  /**
   * Ask again while responses or sockets stay open, once per session and target however many are
   * open; end them all on a no, a changed target or computer, or an API gone quiet too long.
   */
  function watch(label: string, token: string, target: PortPreviewTarget, end: () => void) {
    const key = `${token}\0${label}\0${target.hostname}\0${target.port}\0${target.container}`;
    let entry = watched.get(key);
    if (!entry) {
      let lastYes = performance.now();
      const ends = new Set<() => void>();
      const endAll = () => {
        watched.delete(key);
        for (const ended of ends) ended();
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
    current.ends.add(end);
    return () => {
      current.ends.delete(end);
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

  function labelOf(req: IncomingMessage) {
    return portPreviewLabel(origin, req.headers.host);
  }

  /** Whether the Host is on the preview pattern at all; one without a valid label is refused. */
  function claims(req: IncomingMessage) {
    return portPreviewHostLabel(origin, req.headers.host) !== null;
  }

  /**
   * A visitor with no session here goes to the app as a top-level page, with a fresh bind cookie
   * set in this browser first: the app makes a grant only with this browser's own app session, and
   * the grant only works beside this cookie, which no page can write or guess.
   */
  function toApp(req: IncomingMessage, res: ServerResponse, label: string) {
    if (!topLevelPage(req)) return writeRefusal(res, 403, "Forbidden");
    // The way back must fit a grant and a Location header; one that cannot is said so.
    if (!isPortPreviewPath(req.url)) return writeRefusal(res, 414, "Address too long or not plain");
    const bind = newPortPreviewToken();
    const path = req.url;
    const target = new URL(PORT_PREVIEW_APP_ENTER_PATH, appOrigin);
    target.search = new URLSearchParams({
      label,
      h: portPreviewBindHash(bind),
      p: path,
    }).toString();
    res.writeHead(302, {
      ...OWN_HEADERS,
      location: target.toString(),
      "set-cookie": `${PORT_PREVIEW_BIND_COOKIE}=${bind}; Path=/; Max-Age=${PORT_PREVIEW_BIND_TTL_MS / 1000}; Secure; HttpOnly; SameSite=Lax`,
    });
    res.end();
  }

  async function enter(req: IncomingMessage, res: ServerResponse, label: string, query: string) {
    if (req.method !== "GET") return writeRefusal(res, 405, "Method not allowed");
    // The bind cookie, not where the request came from, decides: a grant works only in the
    // browser that went to the app for it, wherever the app itself is served.
    const bind = previewToken(req.headers.cookie, PORT_PREVIEW_BIND_COOKIE);
    if (!bind) return writeRefusal(res, 403, "Forbidden");
    const grant = new URLSearchParams(query).get("g") ?? "";
    const answer = await ask(PORT_PREVIEW_ENTER_ENDPOINT, { label, grant, bind });
    const entered = answer?.ok
      ? ((await readJson(answer)) as { token?: unknown; path?: unknown } | undefined)
      : undefined;
    if (!isPortPreviewToken(entered?.token))
      return writeRefusal(
        res,
        answer?.status === 503 ? 503 : 403,
        answer?.status === 503 ? "Preview unavailable" : "Forbidden",
      );
    // Lax, not Strict: a page opened from another site, a bookmark followed from one, would
    // otherwise arrive without it and be sent round to the app again and again.
    res.writeHead(303, {
      ...OWN_HEADERS,
      location: isPortPreviewPath(entered.path) ? entered.path : "/",
      "set-cookie": [
        `${PORT_PREVIEW_COOKIE}=${entered.token}; Path=/; Max-Age=${PORT_PREVIEW_SESSION_TTL_MS / 1000}; Secure; HttpOnly; SameSite=Lax`,
        `${PORT_PREVIEW_BIND_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`,
      ],
    });
    res.end();
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const label = labelOf(req);
    if (!label) return writeRefusal(res, 404, "Not found");
    const ownOrigin = portPreviewUrl(origin, label, "");
    const url = req.url!;
    if (!url.startsWith("/")) return writeRefusal(res, 400, "Bad request");
    const queryAt = url.indexOf("?");
    const pathname = queryAt < 0 ? url : url.slice(0, queryAt);
    if (pathname === PORT_PREVIEW_ENTER_PATH)
      return enter(req, res, label, queryAt < 0 ? "" : url.slice(queryAt + 1));
    // A service worker would outlive the session and answer for the preview without asking.
    if (req.headers["service-worker"] === "script") return writeRefusal(res, 403, "Forbidden");
    if (!sentByThisPreview(req, ownOrigin)) return writeRefusal(res, 403, "Forbidden");
    if (Number(req.headers["content-length"] ?? 0) > limits.maxBodyBytes)
      return writeRefusal(res, 413, "Too large");
    const token = previewToken(req.headers.cookie);
    if (!token) return toApp(req, res, label);
    const release = hold(`label:${label}`, limits.maxConnections);
    if (!release) return writeRefusal(res, 429, "Too many connections");
    res.once("close", release);
    const authorized = await authorize(label, token);
    if (res.destroyed) return;
    if (authorized.state === "refused") return toApp(req, res, label);
    if (authorized.state !== "open")
      return writeRefusal(res, refusalStatus(authorized.state), "Preview unavailable");
    const { target } = authorized;
    const releasePerson = hold(`holder:${target.holder}`, limits.maxConnectionsPerPerson);
    if (!releasePerson) return writeRefusal(res, 429, "Too many connections");
    res.once("close", releasePerson);
    const upstream = http.request({
      host: target.hostname,
      port: target.port,
      method: req.method,
      path: url,
      headers: forwardedRequestHeaders(req.headers, ownOrigin, target.port),
      setHost: false,
    });
    const stop = watch(label, token, target, () => {
      upstream.destroy();
      res.destroy();
    });
    res.once("close", () => {
      stop();
      upstream.destroy();
    });
    upstream.setTimeout(limits.httpIdleMs, () => upstream.destroy(new Error("idle")));
    upstream.on("response", (incoming) => {
      try {
        res.writeHead(
          incoming.statusCode!,
          previewResponseHeaders(incoming.headers, ownOrigin, target.port),
        );
      } catch (error) {
        // A header Node will not send (a bad character the bot wrote) fails this response only.
        failed(res, error);
        incoming.destroy();
        return;
      }
      incoming.pipe(res);
    });
    upstream.on("error", (error) => {
      log.warn("preview.port_proxy.upstream_failed", {
        "error.code": (error as NodeJS.ErrnoException).code ?? "UNKNOWN",
      });
      if (res.headersSent) res.destroy();
      else writeRefusal(res, 502, "Preview unavailable");
    });
    let received = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.length;
        if (received > limits.maxBodyBytes) {
          upstream.destroy();
          if (!res.headersSent) writeRefusal(res, 413, "Too large");
          return done();
        }
        done(null, chunk);
      },
    });
    req.pipe(limit).pipe(upstream);
  }

  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    // A browser that hangs up (or resets) is gone; nothing is opened for it.
    socket.on("error", () => socket.destroy());
    socket.once("end", () => socket.destroy());
    const refuse = (status: number) => {
      socket.end(
        `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      );
    };
    const label = labelOf(req);
    if (!label) return refuse(404);
    const ownOrigin = portPreviewUrl(origin, label, "");
    const url = req.url!;
    // A socket from any other page on the site would carry this preview's cookie.
    if (
      !url.startsWith("/") ||
      url.split("?", 1)[0] === PORT_PREVIEW_ENTER_PATH ||
      req.headers.origin !== ownOrigin ||
      String(req.headers.upgrade).toLowerCase() !== "websocket"
    )
      return refuse(403);
    const token = previewToken(req.headers.cookie);
    if (!token) return refuse(403);
    const release = hold(`label:${label}`, limits.maxConnections);
    if (!release) return refuse(429);
    socket.once("close", release);
    const authorized = await authorize(label, token);
    if (socket.destroyed) return;
    if (authorized.state !== "open") return refuse(refusalStatus(authorized.state));
    const { target } = authorized;
    const releasePerson = hold(`holder:${target.holder}`, limits.maxConnectionsPerPerson);
    if (!releasePerson) return refuse(429);
    socket.once("close", releasePerson);
    const headers = forwardedRequestHeaders(req.headers, ownOrigin, target.port);
    headers.connection = "Upgrade";
    headers.upgrade = "websocket";
    // Node's own HTTP client reads the bot's answer: only a real 101 comes out as an upgrade.
    const upstream = http.request({
      host: target.hostname,
      port: target.port,
      method: "GET",
      path: url,
      headers,
      setHost: false,
    });
    let tunnelled: net.Socket | undefined;
    const stop = watch(label, token, target, () => {
      upstream.destroy();
      tunnelled?.destroy();
      socket.destroy();
    });
    socket.once("close", () => {
      stop();
      upstream.destroy();
      tunnelled?.destroy();
    });
    upstream.setTimeout(limits.httpIdleMs, () => upstream.destroy(new Error("idle")));
    upstream.on("error", () => socket.destroy());
    // Anything else is answered once, the connection closed, and nothing else crosses it.
    upstream.on("response", (incoming) => {
      incoming.destroy();
      // Closed once the answer has gone out, never before.
      socket.end(
        responseHead(incoming.statusCode!, incoming.headers, ownOrigin, target.port, false),
        () => socket.destroy(),
      );
    });
    upstream.on("upgrade", (incoming, tunnel: net.Socket, early: Buffer) => {
      if (!upgradedFor(req.headers["sec-websocket-key"], incoming.headers)) {
        tunnel.destroy();
        socket.end(
          `HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
          () => socket.destroy(),
        );
        return;
      }
      tunnelled = tunnel;
      const close = () => {
        socket.destroy();
        tunnel.destroy();
      };
      tunnel.once("close", () => {
        stop();
        socket.destroy();
      });
      tunnel.on("error", close);
      for (const side of [socket as net.Socket, tunnel]) {
        side.setTimeout(limits.socketIdleMs);
        side.on("timeout", close);
      }
      socket.write(responseHead(101, incoming.headers, ownOrigin, target.port, true));
      if (early.length) socket.write(early);
      if (head.length) tunnel.write(head);
      socket.pipe(tunnel);
      tunnel.pipe(socket);
    });
    upstream.end();
  }

  /** A request that fails in any way fails alone: answered 502 if it can be, closed if not. */
  function failed(res: ServerResponse, error: unknown) {
    log.warn("preview.port_proxy.request_failed", {
      "error.code": (error as NodeJS.ErrnoException | null)?.code ?? "UNKNOWN",
    });
    if (res.headersSent || res.destroyed) return res.destroy();
    try {
      writeRefusal(res, 502, "Preview unavailable");
    } catch {
      // Even the refusal could not be written: the connection goes, the server stays.
      res.destroy();
    }
  }

  return {
    claims,
    handle: (req: IncomingMessage, res: ServerResponse) =>
      handle(req, res).catch((error: unknown) => failed(res, error)),
    upgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) =>
      upgrade(req, socket, head).catch((error: unknown) => {
        log.warn("preview.port_proxy.upgrade_failed", {
          "error.code": (error as NodeJS.ErrnoException | null)?.code ?? "UNKNOWN",
        });
        socket.destroy();
      }),
  };
}

/** Whether a request belongs to a preview host, by this process's own setting. */
export function portPreviewOwns(req: Pick<IncomingMessage, "headers">, env = process.env) {
  return portPreviewHostLabel(portPreviewOrigin(env), req.headers.host) !== null;
}

/**
 * Put the proxy in front of everything else on the web server, for preview hosts only. Off, and
 * nothing is added, without DOZO_PORT_PREVIEW_ORIGIN.
 */
export function attachPortPreviewProxy(
  server: {
    middlewares: {
      use(handler: (req: IncomingMessage, res: ServerResponse, next: () => void) => void): unknown;
    };
    httpServer: {
      on(
        event: "upgrade",
        listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void,
      ): unknown;
    } | null;
  },
  settings: { api: string; log: Pick<Logger, "warn">; screenProxySecret: () => string },
  origin = portPreviewOrigin(),
  limits?: Partial<typeof PREVIEW_LIMITS>,
  appOrigin = process.env.WEB_ORIGIN,
) {
  if (!origin) return;
  if (!appOrigin)
    throw new Error("Port previews need WEB_ORIGIN, the app's own origin, on the web server");
  const proxy = createPortPreviewProxy({
    origin,
    appOrigin: new URL(appOrigin).origin,
    api: settings.api,
    secret: settings.screenProxySecret(),
    log: settings.log,
    limits,
  });
  server.middlewares.use((req, res, next) => {
    if (!proxy.claims(req)) return next();
    void proxy.handle(req, res);
  });
  server.httpServer?.on("upgrade", (req, socket, head) => {
    if (proxy.claims(req)) void proxy.upgrade(req, socket, head);
  });
}

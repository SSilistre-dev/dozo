// Port previews: on a preview host (DOZO_PORT_PREVIEW_ORIGIN) the web server is only this proxy.
// No app page, no /api, no screen: every request is either the entry that turns a grant into the
// preview cookie, or a request to the bot's server at the address the API names.
import type {
  IncomingHttpHeaders,
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from "node:http";
import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import { Transform } from "node:stream";
import type { PortPreviewOrigin, PortPreviewTarget } from "@rakazo/core/node/dozo-port-preview";
import {
  isPortPreviewTarget,
  isPortPreviewToken,
  PORT_PREVIEW_COOKIE,
  PORT_PREVIEW_ENTER_ENDPOINT,
  PORT_PREVIEW_ENTER_PATH,
  PORT_PREVIEW_SESSION_TTL_MS,
  PORT_PREVIEW_TARGET_ENDPOINT,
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
  recheckMs: 5_000,
  unconfirmedMs: 15_000,
  cachedSessions: 5_000,
};
const MAX_HANDSHAKE_BYTES = 64 * 1024;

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

/** The preview cookie's value, or null. */
export function previewToken(cookie: string | undefined): string | null {
  for (const pair of cookie?.split(";") ?? []) {
    const separator = pair.indexOf("=");
    if (separator > 0 && pair.slice(0, separator).trim() === PORT_PREVIEW_COOKIE) {
      const value = pair.slice(separator + 1).trim();
      return isPortPreviewToken(value) ? value : null;
    }
  }
  return null;
}

function isOurCookieName(name: string) {
  return name.toLowerCase().startsWith("__host-dozo");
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
    .filter((pair) => pair && !isOurCookieName(pair.split("=", 1)[0]!.trim()));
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
  // A CDN in front must not rewrite or inject into what the bot serves.
  safe["cache-control"] = [headers["cache-control"], "no-transform"].filter(Boolean).join(", ");
  return safe;
}

/** The same rules for a WebSocket handshake's raw response head. */
export function filterHandshake(head: Buffer, ownOrigin: string, port: number): Buffer | null {
  const end = head.indexOf("\r\n\r\n");
  if (end < 0) return null;
  const [status = "", ...lines] = head.subarray(0, end).toString("latin1").split("\r\n");
  const headers: IncomingHttpHeaders = {};
  for (const line of lines) {
    const separator = line.indexOf(":");
    if (separator <= 0) return null;
    const name = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (name === "set-cookie") headers["set-cookie"] = [...(headers["set-cookie"] ?? []), value];
    else headers[name] = headers[name] ? `${headers[name]}, ${value}` : value;
  }
  const safe = previewResponseHeaders(headers, ownOrigin, port, true);
  const out = [status];
  for (const [name, value] of Object.entries(safe))
    for (const item of [value].flat()) out.push(`${name}: ${item}`);
  return Buffer.concat([
    Buffer.from(`${out.join("\r\n")}\r\n\r\n`, "latin1"),
    head.subarray(end + 4),
  ]);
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

export interface PortPreviewProxyOptions {
  origin: PortPreviewOrigin;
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
  const { origin, api, secret, log } = options;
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

  /** Ask again while a response or socket stays open; end it on a no or a changed target. */
  function watch(label: string, token: string, target: PortPreviewTarget, end: () => void) {
    let lastYes = performance.now();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const result = await authorize(label, token, true);
      if (stopped) return;
      if (result.state === "open") {
        if (result.target.hostname !== target.hostname || result.target.port !== target.port)
          return end();
        lastYes = performance.now();
      } else if (
        result.state !== "unavailable" ||
        performance.now() - lastYes > limits.unconfirmedMs
      ) {
        return end();
      }
      timer = setTimeout(tick, limits.recheckMs);
      timer.unref?.();
    };
    timer = setTimeout(tick, limits.recheckMs);
    timer.unref?.();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }

  /** Hold one of the preview's connections, or false when all of them are in use. */
  function hold(label: string): (() => void) | false {
    const count = open.get(label) ?? 0;
    if (count >= limits.maxConnections) return false;
    open.set(label, count + 1);
    return () => {
      const left = open.get(label)! - 1;
      if (left <= 0) open.delete(label);
      else open.set(label, left);
    };
  }

  function labelOf(req: IncomingMessage) {
    return portPreviewLabel(origin, req.headers.host);
  }

  async function enter(req: IncomingMessage, res: ServerResponse, label: string, query: string) {
    if (req.method !== "GET") return writeRefusal(res, 405, "Method not allowed");
    const grant = new URLSearchParams(query).get("g") ?? "";
    const answer = await ask(PORT_PREVIEW_ENTER_ENDPOINT, { label, grant });
    const token = answer?.ok
      ? ((await readJson(answer)) as { token?: unknown } | undefined)?.token
      : undefined;
    if (!isPortPreviewToken(token))
      return writeRefusal(
        res,
        answer?.status === 503 ? 503 : 403,
        answer?.status === 503 ? "Preview unavailable" : "Forbidden",
      );
    res.writeHead(303, {
      location: "/",
      "set-cookie": `${PORT_PREVIEW_COOKIE}=${token}; Path=/; Max-Age=${PORT_PREVIEW_SESSION_TTL_MS / 1000}; Secure; HttpOnly; SameSite=Lax`,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-security-policy": "frame-ancestors 'none'",
      "x-frame-options": "DENY",
    });
    res.end();
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const label = labelOf(req)!;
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
    if (!token) return writeRefusal(res, 403, "Forbidden");
    const release = hold(label);
    if (!release) return writeRefusal(res, 429, "Too many connections");
    res.once("close", release);
    const authorized = await authorize(label, token);
    if (res.destroyed) return;
    if (authorized.state !== "open")
      return writeRefusal(
        res,
        refusalStatus(authorized.state),
        authorized.state === "refused" ? "Forbidden" : "Preview unavailable",
      );
    const { target } = authorized;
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
      res.writeHead(
        incoming.statusCode!,
        previewResponseHeaders(incoming.headers, ownOrigin, target.port),
      );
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
    const label = labelOf(req)!;
    const ownOrigin = portPreviewUrl(origin, label, "");
    const refuse = (status: number) => {
      socket.end(
        `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      );
    };
    const url = req.url!;
    // A socket from any other page on the site would carry this preview's cookie.
    if (
      !url.startsWith("/") ||
      url.split("?", 1)[0] === PORT_PREVIEW_ENTER_PATH ||
      req.headers.origin !== ownOrigin
    )
      return refuse(403);
    const token = previewToken(req.headers.cookie);
    if (!token) return refuse(403);
    const release = hold(label);
    if (!release) return refuse(429);
    socket.once("close", release);
    const authorized = await authorize(label, token);
    if (socket.destroyed) return;
    if (authorized.state !== "open") return refuse(refusalStatus(authorized.state));
    const { target } = authorized;
    const upstream = net.connect({ host: target.hostname, port: target.port });
    const close = () => {
      socket.destroy();
      upstream.destroy();
    };
    const stop = watch(label, token, target, close);
    socket.once("close", () => {
      stop();
      upstream.destroy();
    });
    upstream.once("close", () => {
      stop();
      socket.destroy();
    });
    upstream.on("error", () => socket.destroy());
    for (const side of [socket as net.Socket, upstream]) {
      side.setTimeout(limits.socketIdleMs);
      side.on("timeout", close);
    }
    upstream.once("connect", () => {
      const lines = [`GET ${url} HTTP/1.1`];
      const headers = forwardedRequestHeaders(req.headers, ownOrigin, target.port);
      headers.connection = "Upgrade";
      headers.upgrade = req.headers.upgrade!;
      for (const [name, value] of Object.entries(headers))
        for (const item of [value!].flat()) lines.push(`${name}: ${item}`);
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length) upstream.write(head);
      socket.pipe(upstream);
      let response = Buffer.alloc(0);
      const forward = (chunk: Buffer) => {
        response = Buffer.concat([response, chunk]);
        if (response.length > MAX_HANDSHAKE_BYTES) return close();
        if (response.indexOf("\r\n\r\n") < 0) return;
        upstream.off("data", forward);
        const safe = filterHandshake(response, ownOrigin, target.port);
        if (!safe) return close();
        socket.write(safe);
        upstream.pipe(socket);
      };
      upstream.on("data", forward);
    });
  }

  return { labelOf, handle, upgrade };
}

/** Whether a request belongs to a preview host, by this process's own setting. */
export function portPreviewOwns(req: Pick<IncomingMessage, "headers">, env = process.env) {
  return portPreviewLabel(portPreviewOrigin(env), req.headers.host) !== null;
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
) {
  if (!origin) return;
  const proxy = createPortPreviewProxy({
    origin,
    api: settings.api,
    secret: settings.screenProxySecret(),
    log: settings.log,
    limits,
  });
  server.middlewares.use((req, res, next) => {
    if (proxy.labelOf(req) === null) return next();
    void proxy.handle(req, res);
  });
  server.httpServer?.on("upgrade", (req, socket, head) => {
    if (proxy.labelOf(req) !== null) void proxy.upgrade(req, socket, head);
  });
}

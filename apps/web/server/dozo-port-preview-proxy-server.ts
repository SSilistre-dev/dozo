import type { IncomingMessage, ServerResponse } from "node:http";
import http from "node:http";
import type net from "node:net";
import type { Duplex } from "node:stream";
import { Transform } from "node:stream";
import type { PortPreviewOrigin } from "@rakazo/core/node/dozo-port-preview";
import {
  PORT_PREVIEW_ENTER_PATH,
  portPreviewHostLabel,
  portPreviewLabel,
  portPreviewUrl,
} from "@rakazo/core/node/dozo-port-preview";
import type { Logger } from "@rakazo/logging";
import {
  forwardedRequestHeaders,
  previewResponseHeaders,
  previewToken,
  responseHead,
  upgradedFor,
} from "./dozo-port-preview-proxy-headers.js";
import {
  createPreviewEntry,
  refusalStatus,
  sentByThisPreview,
  writeRefusal,
} from "./dozo-port-preview-proxy-pages.js";
import { createPreviewSessions, PREVIEW_LIMITS } from "./dozo-port-preview-proxy-sessions.js";

// The proxy itself: one preview's requests and WebSockets, checked, limited and passed on to the
// bot's server (dozo-port-preview-proxy.ts).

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
  const { ask, authorize, watch, hold } = createPreviewSessions({ api, secret, limits });
  const { toApp, enter } = createPreviewEntry({ appOrigin, ask });

  function labelOf(req: IncomingMessage) {
    return portPreviewLabel(origin, req.headers.host);
  }

  /** Whether the Host is on the preview pattern at all; one without a valid label is refused. */
  function claims(req: IncomingMessage) {
    return portPreviewHostLabel(origin, req.headers.host) !== null;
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

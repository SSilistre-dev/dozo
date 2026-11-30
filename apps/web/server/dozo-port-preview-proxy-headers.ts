import { createHash } from "node:crypto";
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http";
import http from "node:http";
import { isPortPreviewToken, PORT_PREVIEW_COOKIE } from "@rakazo/core/node/dozo-port-preview";

// The headers and cookies of a preview: what the bot's server is sent, what the browser gets back
// and the WebSocket handshake (dozo-port-preview-proxy.ts).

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

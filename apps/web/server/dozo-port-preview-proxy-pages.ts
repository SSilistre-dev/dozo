import type { IncomingMessage, ServerResponse } from "node:http";
import {
  isPortPreviewPath,
  isPortPreviewToken,
  newPortPreviewToken,
  PORT_PREVIEW_APP_ENTER_PATH,
  PORT_PREVIEW_BIND_COOKIE,
  PORT_PREVIEW_BIND_TTL_MS,
  PORT_PREVIEW_COOKIE,
  PORT_PREVIEW_ENTER_ENDPOINT,
  PORT_PREVIEW_SESSION_TTL_MS,
  portPreviewBindHash,
} from "@rakazo/core/node/dozo-port-preview";
import { previewToken } from "./dozo-port-preview-proxy-headers.js";
import type { Authorization } from "./dozo-port-preview-proxy-sessions.js";
import { readJson } from "./dozo-port-preview-proxy-sessions.js";

// The answers a preview gives itself: refusals, the way to the app to sign in and the entry that
// turns a grant into the preview cookie (dozo-port-preview-proxy.ts).

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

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

export function writeRefusal(res: ServerResponse, status: number, body: string) {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": "frame-ancestors 'none'",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
  });
  res.end(body);
}

export function refusalStatus(state: Exclude<Authorization["state"], "open">) {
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

export function createPreviewEntry({
  appOrigin,
  ask,
}: {
  appOrigin: string;
  ask: (endpoint: string, body: Record<string, string>) => Promise<Response | null>;
}) {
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

  return { toApp, enter };
}

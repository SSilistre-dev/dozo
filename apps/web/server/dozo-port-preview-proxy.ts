// Port previews: on a preview host (DOZO_PORT_PREVIEW_ORIGIN) the web server is only this proxy.
// No app page, no /api, no screen: every request is either the entry that turns a grant into the
// preview cookie, or a request to the bot's server at the address the API names.

import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { portPreviewHostLabel, portPreviewOrigin } from "@rakazo/core/node/dozo-port-preview";
import type { Logger } from "@rakazo/logging";
import { createPortPreviewProxy } from "./dozo-port-preview-proxy-server.js";
import type { PREVIEW_LIMITS } from "./dozo-port-preview-proxy-sessions.js";

export {
  allowedSetCookie,
  forwardedRequestHeaders,
  isSiteCookieName,
  previewResponseHeaders,
  previewToken,
  responseHead,
  upgradedFor,
  websocketAccept,
} from "./dozo-port-preview-proxy-headers.js";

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

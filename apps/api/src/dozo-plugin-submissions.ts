import { PLUGIN_SUBMISSION_PREVIEW_PATH, PLUGIN_SUBMISSIONS_PATH } from "@rakazo/contracts";
import type { Context } from "hono";
import { Hono } from "hono";
import { pluginSubmissionRoutes as upstreamRoutes } from "./integrations/plugin-submissions.js";

/**
 * Upstream's plugin submission routes. With DOZO_PLUGIN_SUBMISSIONS=closed (the production compose
 * file's default) the public submission form and its preview answer 403 and store nothing (the preview
 * would spend the server's anonymous GitHub quota for a form nobody can send); the rest is unchanged.
 * The API decides it, so it holds whichever way a request arrives.
 */
export function pluginSubmissionRoutes(
  deps: Parameters<typeof upstreamRoutes>[0],
  closed = process.env.DOZO_PLUGIN_SUBMISSIONS === "closed",
) {
  const routes = upstreamRoutes(deps);
  if (!closed) return routes;
  const app = new Hono();
  const refuse = (c: Context) => c.json({ error: "Plugin submissions are closed" }, 403);
  app.post(PLUGIN_SUBMISSIONS_PATH, refuse);
  app.post(PLUGIN_SUBMISSION_PREVIEW_PATH, refuse);
  app.route("/", routes);
  return app;
}

import * as z from "zod";
import { pageBrowserRequestSchema as upstreamSchema } from "./page-browser-schema.js";

export { pageBrowserTimeoutMs } from "./page-browser-schema.js";

/**
 * Upstream's page browser request, which may also name sites the page browser must take no step on
 * (packages/adapters/src/dozo-locked-sites.ts). Names only, by registrable domain.
 */
export const pageBrowserRequestSchema = z.intersection(
  upstreamSchema,
  z.object({ lockedSites: z.array(z.string().min(1).max(253)).max(500).optional() }),
);

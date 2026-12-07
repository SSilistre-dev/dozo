import { createConnectionLogos } from "@rakazo/adapters";
import { catalogImageUrl } from "./dozo-plugin-catalog.js";
import type { RouterDeps } from "./router.js";

/**
 * Managed app logos for the catalog route: every logo on our own address (stored and served like
 * the plugin catalog's), or none while it is being fetched. A provider's address never reaches a
 * client.
 */
export function dozoConnectionLogos(deps: Pick<RouterDeps, "prisma" | "env">) {
  const logos = createConnectionLogos({ prisma: deps.prisma, imageUrl: catalogImageUrl(deps) });
  return <T extends { logo?: string | null }>(items: T[]) => logos.own(items);
}

export { recordToolConnected } from "./integrations/tool-connect-analytics.js";

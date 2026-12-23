import {
  CATALOG_IMAGE_TYPE,
  createPersistentPluginMarketplace,
  createPluginMarketplace,
  storedCatalogImage,
} from "@rakazo/adapters";
import type { PrismaClient } from "@rakazo/db";
import type { Hono } from "hono";
import type { RouterDeps } from "./router.js";

/** Where catalog logos and site icons are served from, on the app's own domain. */
export const CATALOG_IMAGE_PATH = "/api/dozo/catalog-images";

/**
 * A stored image's address. Absolute, because the mobile app draws it without a page to resolve it
 * against. The origin is read when a picture is named, so a router built without an environment
 * (upstream's tests) still builds.
 */
export const catalogImageUrl =
  (deps: Pick<RouterDeps, "env">) =>
  (file: string): string =>
    `${deps.env.webOrigin.replace(/\/+$/, "")}${CATALOG_IMAGE_PATH}/${file}`;

/**
 * What the server hands the catalog beside the router's own dependencies: its stop, which ends a
 * running refresh so its registry reads do not keep the stopped API alive, and whether registries
 * are read at all (PLUGIN_REGISTRIES_ENABLED).
 */
export const dozoPluginCatalogWiring = (stopping: AbortSignal, registriesEnabled = true) => ({
  dozoPluginCatalogStopping: stopping,
  dozoPluginRegistriesEnabled: registriesEnabled,
});

/** The plugin catalog the Apps page browses, kept in Postgres and warmed when the API starts. */
export function dozoPluginMarketplace(
  deps: Pick<RouterDeps, "prisma" | "pluginMarketplaceRead" | "env"> &
    Partial<ReturnType<typeof dozoPluginCatalogWiring>>,
) {
  // Turned off: nothing is fetched, and no registry stored before is shown either.
  if (deps.dozoPluginRegistriesEnabled === false)
    return createPluginMarketplace(deps.pluginMarketplaceRead, []);
  return createPersistentPluginMarketplace({
    prisma: deps.prisma,
    read: deps.pluginMarketplaceRead,
    imageUrl: catalogImageUrl(deps),
    signal: deps.dozoPluginCatalogStopping,
  });
}

/**
 * Serves a stored image by its content hash. Public, like the catalog's own pictures were: a name
 * is only ever a hash the catalog listed, so nothing else can be asked for, and the bytes behind a
 * name never change, so browsers and the CDN keep them for a year.
 */
export function mountDozoCatalogImages(app: Hono, prisma: Pick<PrismaClient, "dozoCatalogImage">) {
  app.get(`${CATALOG_IMAGE_PATH}/:file`, async (c) => {
    const body = await storedCatalogImage(prisma, c.req.param("file"));
    const headers = { "x-content-type-options": "nosniff" };
    // A miss is cached briefly too, so the CDN answers repeats of a made-up name, not the database.
    if (!body) return c.body(null, 404, { ...headers, "cache-control": "public, max-age=300" });
    return c.body(body, 200, {
      ...headers,
      "content-type": CATALOG_IMAGE_TYPE,
      "cache-control": "public, max-age=31536000, immutable",
    });
  });
}

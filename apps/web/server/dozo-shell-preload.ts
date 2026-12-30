import type { Plugin } from "vite";

/** The named meta tags `public/dozo-boot.js` reads before the entry script runs. */
export const ENTRY_PRELOAD_META = "dozo-entry-preload";
export const APP_PRELOAD_META = "dozo-app-preload";
export const SHELL_PRELOAD_META = "dozo-shell-preload";

type BundleChunk = {
  type: "chunk";
  fileName: string;
  imports: string[];
  facadeModuleId?: string | null;
};
type Bundle = Record<string, BundleChunk | { type: "asset" }>;

/** `fileName` and every chunk it imports statically. */
function closure(bundle: Bundle, fileName: string, seen = new Set<string>()): Set<string> {
  const chunk = bundle[fileName];
  if (seen.has(fileName) || chunk?.type !== "chunk") return seen;
  seen.add(fileName);
  for (const next of chunk.imports) closure(bundle, next, seen);
  return seen;
}

/** The files of the chunk made from `facade`, not in `loaded`, dependencies first. */
function filesOf(bundle: Bundle, facade: string, loaded: Set<string>): string[] {
  const chunk = Object.values(bundle).find(
    (item): item is BundleChunk =>
      item.type === "chunk" && Boolean(item.facadeModuleId?.endsWith(facade)),
  );
  if (!chunk) return [];
  return [...closure(bundle, chunk.fileName)].filter((file) => !loaded.has(file)).reverse();
}

/** The modules the entry (`src/dozo-entry.ts`) loads one after another, in its order. */
const ENTRY_STAGES = [
  "/src/dozo-entry-framework.ts",
  "/src/zod-config.ts",
  "/src/monitoring-bootstrap.ts",
  "/src/lib/dozo-boot.ts",
  "/src/main.tsx",
];

/**
 * The files the entry script does not import itself, in the order the browser should ask for them:
 * the startup code the entry loads in stages (every page), the app's chunk (`src/dozo-app.tsx`
 * starts it for every page but the sign-in ones), and the signed-in app's chunk with the shared
 * chunks only it needs. Each is empty when the build has no such chunk.
 */
export function preloadFiles(
  bundle: Bundle,
  entryFileName: string,
): { entry: string[]; app: string[]; shell: string[] } {
  const loaded = closure(bundle, entryFileName);
  const entry: string[] = [];
  for (const stage of ENTRY_STAGES) {
    for (const file of filesOf(bundle, stage, loaded)) {
      loaded.add(file);
      entry.push(file);
    }
  }
  const app = filesOf(bundle, "/src/dozo-full-app.tsx", loaded);
  const shell = filesOf(bundle, "/pages/dozo-signed-in.tsx", new Set([...loaded, ...app]));
  shell.push(...filesOf(bundle, "/pages/dozo-shell.tsx", new Set([...loaded, ...app, ...shell])));
  return { entry, app, shell };
}

/**
 * Names those files in the page, so the browser fetches them beside the entry script instead of
 * after it has run (`public/dozo-boot.js` turns the names into preloads: the startup code's on every
 * page, the app's on every page but the sign-in ones, the signed-in app's on a chat route of someone
 * who signed in before). Meta
 * tags, because the page's content security policy allows no inline script.
 */
export function dozoShellPreload(): Plugin {
  let base = "/";
  return {
    name: "dozo-shell-preload",
    apply: "build",
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        if (!ctx.bundle || !ctx.chunk) return;
        const files = preloadFiles(ctx.bundle as unknown as Bundle, ctx.chunk.fileName);
        const tags = (
          [
            [ENTRY_PRELOAD_META, files.entry],
            [APP_PRELOAD_META, files.app],
            [SHELL_PRELOAD_META, files.shell],
          ] as const
        )
          .filter(([, names]) => names.length)
          .map(([name, names]) => ({
            tag: "meta",
            attrs: { name, content: names.map((file) => `${base}${file}`).join(" ") },
            injectTo: "head-prepend" as const,
          }));
        return tags.length ? tags : undefined;
      },
    },
  };
}

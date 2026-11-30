import type { Plugin } from "vite";

/** The named meta tag `public/dozo-boot.js` reads before the entry script runs. */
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

/**
 * The files of the signed-in app's chunk and the shared chunks it needs that the entry does not
 * already load, in the order the browser should ask for them. Empty when the build has no such chunk.
 */
export function shellPreloadFiles(bundle: Bundle, entryFileName: string): string[] {
  const shell = Object.values(bundle).find(
    (item): item is BundleChunk =>
      item.type === "chunk" && Boolean(item.facadeModuleId?.endsWith("/pages/dozo-signed-in.tsx")),
  );
  if (!shell) return [];
  const loaded = closure(bundle, entryFileName);
  return [...closure(bundle, shell.fileName)].filter((file) => !loaded.has(file)).reverse();
}

/**
 * Names the signed-in app's files in the page, so a returning user's browser fetches them beside the
 * entry script instead of after it has run (`public/dozo-boot.js` turns the names into preloads on a
 * chat route). A meta tag, because the page's content security policy allows no inline script.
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
        const files = shellPreloadFiles(ctx.bundle as unknown as Bundle, ctx.chunk.fileName);
        if (!files.length) return;
        return [
          {
            tag: "meta",
            attrs: {
              name: SHELL_PRELOAD_META,
              content: files.map((file) => `${base}${file}`).join(" "),
            },
            injectTo: "head-prepend",
          },
        ];
      },
    },
  };
}

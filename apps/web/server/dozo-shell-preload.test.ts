import { expect, it } from "vitest";
import {
  APP_PRELOAD_META,
  dozoShellPreload,
  preloadFiles,
  SHELL_PRELOAD_META,
  SIGN_IN_PRELOAD_META,
} from "./dozo-shell-preload.js";

const chunk = (fileName: string, imports: string[] = [], facadeModuleId?: string) => ({
  type: "chunk" as const,
  fileName,
  imports,
  facadeModuleId,
});

const bundle = {
  "assets/index.js": chunk("assets/index.js", ["assets/react.js"]),
  "assets/react.js": chunk("assets/react.js"),
  "assets/app.js": chunk(
    "assets/app.js",
    ["assets/react.js", "assets/router.js"],
    "/src/dozo-full-app.tsx",
  ),
  "assets/router.js": chunk("assets/router.js"),
  "assets/shell.js": chunk(
    "assets/shell.js",
    ["assets/react.js", "assets/router.js", "assets/panel.js"],
    "/src/pages/dozo-signed-in.tsx",
  ),
  "assets/panel.js": chunk("assets/panel.js", ["assets/grid.js"]),
  "assets/grid.js": chunk("assets/grid.js"),
  "assets/logo.svg": { type: "asset" as const },
};

it("names the app's chunk, and the signed-in chunk with what only it needs, dependencies first", () => {
  expect(preloadFiles(bundle, "assets/index.js")).toEqual({
    entry: [],
    signIn: [],
    app: ["assets/router.js", "assets/app.js"],
    shell: ["assets/grid.js", "assets/panel.js", "assets/shell.js"],
  });
});

it("preloads the split chat shell after the gate, once per shared dependency", () => {
  const split = {
    ...bundle,
    "assets/chat.js": chunk(
      "assets/chat.js",
      ["assets/panel.js", "assets/react.js", "assets/editor.js"],
      "/src/pages/dozo-shell.tsx",
    ),
    "assets/editor.js": chunk("assets/editor.js"),
  };
  expect(preloadFiles(split, "assets/index.js").shell).toEqual([
    "assets/grid.js",
    "assets/panel.js",
    "assets/shell.js",
    "assets/editor.js",
    "assets/chat.js",
  ]);
});

it("leaves out an import the build did not bundle and follows a circular one once", () => {
  const build = {
    "assets/index.js": chunk("assets/index.js"),
    "assets/app.js": chunk(
      "assets/app.js",
      ["https://cdn.example.test/lib.js", "assets/router.js"],
      "/src/dozo-full-app.tsx",
    ),
    "assets/router.js": chunk("assets/router.js", ["assets/app.js"]),
  };
  expect(preloadFiles(build, "assets/index.js").app).toEqual(["assets/router.js", "assets/app.js"]);
});

it("names nothing when the build has neither chunk", () => {
  expect(preloadFiles({ "assets/index.js": chunk("assets/index.js") }, "assets/index.js")).toEqual({
    entry: [],
    signIn: [],
    app: [],
    shell: [],
  });
});

it("names the startup code the entry loads in stages, in their order, before the app's chunk", () => {
  const staged = {
    "assets/entry.js": chunk("assets/entry.js"),
    "assets/framework.js": chunk(
      "assets/framework.js",
      ["assets/react.js"],
      "/src/dozo-entry-framework.ts",
    ),
    "assets/react.js": chunk("assets/react.js"),
    "assets/main.js": chunk(
      "assets/main.js",
      ["assets/react.js", "assets/router.js"],
      "/src/main.tsx",
    ),
    "assets/router.js": chunk("assets/router.js"),
    "assets/app.js": chunk("assets/app.js", ["assets/router.js"], "/src/dozo-full-app.tsx"),
  };
  expect(preloadFiles(staged, "assets/entry.js")).toEqual({
    entry: ["assets/react.js", "assets/framework.js", "assets/router.js", "assets/main.js"],
    signIn: [],
    app: ["assets/app.js"],
    shell: [],
  });
});

type Hooks = {
  configResolved: (config: { base: string }) => void;
  transformIndexHtml: { handler: (html: string, ctx: unknown) => unknown };
};

it("puts each list, under the build's base, in its own meta tag at the start of the page", () => {
  const plugin = dozoShellPreload() as unknown as Hooks;
  plugin.configResolved({ base: "/app-base/" });
  const ctx = { bundle, chunk: { fileName: "assets/index.js" } };
  expect(plugin.transformIndexHtml.handler("", ctx)).toEqual([
    {
      tag: "meta",
      attrs: {
        name: APP_PRELOAD_META,
        content: "/app-base/assets/router.js /app-base/assets/app.js",
      },
      injectTo: "head-prepend",
    },
    {
      tag: "meta",
      attrs: {
        name: SHELL_PRELOAD_META,
        content: "/app-base/assets/grid.js /app-base/assets/panel.js /app-base/assets/shell.js",
      },
      injectTo: "head-prepend",
    },
  ]);
});

it("discovers sign-in styles and dependencies once without pulling in the app or chat", () => {
  const styled = (file: string, facade: string, imports: string[], css: string[]) => ({
    ...chunk(file, imports, facade),
    viteMetadata: { importedCss: new Set(css) },
  });
  const build = {
    ...bundle,
    "assets/index.js": styled("assets/index.js", "/index.html", [], ["linked.css"]),
    "assets/main.js": styled(
      "assets/main.js",
      "/src/main.tsx",
      ["assets/react.js"],
      ["linked.css", "main.css"],
    ),
    "assets/auth.js": styled(
      "assets/auth.js",
      "/src/pages/dozo-auth.tsx",
      ["assets/react.js", "assets/router.js"],
      ["main.css", "auth.css"],
    ),
  };
  const plugin = dozoShellPreload() as unknown as Hooks;
  plugin.configResolved({ base: "/base/" });
  const tags = plugin.transformIndexHtml.handler("", {
    bundle: build,
    chunk: build["assets/index.js"],
  });
  expect(tags).toContainEqual({
    tag: "meta",
    attrs: {
      name: SIGN_IN_PRELOAD_META,
      content: "/base/main.css /base/auth.css /base/assets/router.js /base/assets/auth.js",
    },
    injectTo: "head-prepend",
  });
  expect(preloadFiles(build, "assets/index.js").app).toEqual(["assets/router.js", "assets/app.js"]);
});

it("adds nothing to a page without a bundle or without those chunks", () => {
  const plugin = dozoShellPreload() as unknown as Hooks;
  expect(plugin.transformIndexHtml.handler("", {})).toBeUndefined();
  const plain = { "assets/index.js": chunk("assets/index.js") };
  expect(
    plugin.transformIndexHtml.handler("", {
      bundle: plain,
      chunk: { fileName: "assets/index.js" },
    }),
  ).toBeUndefined();
});

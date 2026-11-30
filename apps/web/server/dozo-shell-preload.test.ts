import { expect, it } from "vitest";
import { dozoShellPreload, SHELL_PRELOAD_META, shellPreloadFiles } from "./dozo-shell-preload.js";

const chunk = (fileName: string, imports: string[] = [], facadeModuleId?: string) => ({
  type: "chunk" as const,
  fileName,
  imports,
  facadeModuleId,
});

it("names the signed-in chunk and the shared files the entry does not load, dependencies first", () => {
  const bundle = {
    "assets/index.js": chunk("assets/index.js", ["assets/react.js"]),
    "assets/react.js": chunk("assets/react.js"),
    "assets/shell.js": chunk(
      "assets/shell.js",
      ["assets/react.js", "assets/panel.js"],
      "/src/pages/dozo-signed-in.tsx",
    ),
    "assets/panel.js": chunk("assets/panel.js", ["assets/grid.js"]),
    "assets/grid.js": chunk("assets/grid.js"),
    "assets/logo.svg": { type: "asset" as const },
  };
  expect(shellPreloadFiles(bundle, "assets/index.js")).toEqual([
    "assets/grid.js",
    "assets/panel.js",
    "assets/shell.js",
  ]);
});

it("names nothing when the build has no signed-in chunk", () => {
  expect(
    shellPreloadFiles({ "assets/index.js": chunk("assets/index.js") }, "assets/index.js"),
  ).toEqual([]);
});

type Hooks = {
  configResolved: (config: { base: string }) => void;
  transformIndexHtml: { handler: (html: string, ctx: unknown) => unknown };
};

it("puts the files, under the build's base, in a meta tag at the start of the page", () => {
  const plugin = dozoShellPreload() as unknown as Hooks;
  plugin.configResolved({ base: "/app-base/" });
  const bundle = {
    "assets/index.js": chunk("assets/index.js"),
    "assets/shell.js": chunk("assets/shell.js", [], "/src/pages/dozo-signed-in.tsx"),
  };
  const ctx = { bundle, chunk: { fileName: "assets/index.js" } };
  expect(plugin.transformIndexHtml.handler("", ctx)).toEqual([
    {
      tag: "meta",
      attrs: { name: SHELL_PRELOAD_META, content: "/app-base/assets/shell.js" },
      injectTo: "head-prepend",
    },
  ]);
});

it("adds nothing to a page without a bundle or without a signed-in chunk", () => {
  const plugin = dozoShellPreload() as unknown as Hooks;
  expect(plugin.transformIndexHtml.handler("", {})).toBeUndefined();
  const bundle = { "assets/index.js": chunk("assets/index.js") };
  expect(
    plugin.transformIndexHtml.handler("", { bundle, chunk: { fileName: "assets/index.js" } }),
  ).toBeUndefined();
});

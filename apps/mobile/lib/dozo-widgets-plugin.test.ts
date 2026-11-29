import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const mobile = join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(join(mobile, file), "utf8");

type Settings = Record<string, string>;
type Plugin = ((config: unknown) => unknown) & { DOZO_WIDGET_FILES: string[] };

/** Loads the plugin with fakes of the file system and Expo's config plugins. */
function load() {
  const writes: [string, string][] = [];
  const copies: [string, string][] = [];
  const added: { filepath: string; groupName: string; targetUuid: string }[] = [];
  const module = { exports: {} as Plugin };
  runInNewContext(read("plugins/dozo-widgets.js"), {
    module,
    __dirname: join(mobile, "plugins"),
    require: (name: string) => {
      if (name === "node:fs")
        return {
          writeFileSync: (file: string, text: string) => writes.push([file, text]),
          copyFileSync: (from: string, to: string) => copies.push([from, to]),
        };
      if (name === "node:path") return { join };
      if (name === "expo/config-plugins")
        return {
          withXcodeProject: (value: unknown, mod: (config: unknown) => unknown) => mod(value),
          IOSConfig: {
            XcodeUtils: {
              addBuildSourceFileToGroup: (input: (typeof added)[number]) => {
                // Like the real helper, a file already in its group is skipped.
                if (!added.some((entry) => entry.filepath === input.filepath)) added.push(input);
              },
            },
          },
        };
      throw new Error(`Unexpected module: ${name}`);
    },
  });
  return { plugin: module.exports, writes, copies, added };
}

function project(withWidget = true) {
  const debug: Settings = { PRODUCT_NAME: '"RakazoWidgets"' };
  const release: Settings = { PRODUCT_NAME: "RakazoWidgets" };
  const app: Settings = { PRODUCT_NAME: "Dozo" };
  const targets: Record<string, unknown> = {
    "app-target": { name: "Dozo", buildConfigurationList: "app-list" },
    "app-target_comment": "Dozo",
  };
  if (withWidget)
    targets["widget-target"] = { name: '"RakazoWidgets"', buildConfigurationList: "widget-list" };
  const config = {
    ios: { bundleIdentifier: "dev.example.app" },
    modRequest: { platformProjectRoot: "/project/ios" },
    modResults: {
      pbxNativeTargetSection: () => targets,
      pbxXCBuildConfigurationSection: () => ({
        d: { buildSettings: debug },
        r: { buildSettings: release },
        a: { buildSettings: app },
      }),
      hash: {
        project: {
          objects: {
            XCConfigurationList: {
              "widget-list": { buildConfigurations: [{ value: "d" }, { value: "r" }] },
              "app-list": { buildConfigurations: [{ value: "a" }] },
            },
          },
        },
      },
    },
  };
  return { config, debug, release, app };
}

describe("the widget plugin", () => {
  it("adds the fork's widget sources to the widget target and gives it the app's App Group", () => {
    const { plugin, writes, copies, added } = load();
    const { config, debug, release, app } = project();
    plugin(config);
    plugin(config);
    expect(added.map((entry) => entry.filepath)).toEqual(plugin.DOZO_WIDGET_FILES);
    expect(added.every((entry) => entry.targetUuid === "widget-target")).toBe(true);
    expect(added.every((entry) => entry.groupName === "RakazoWidgets")).toBe(true);
    expect(copies[0]).toEqual([
      join(mobile, "ios-widgets", plugin.DOZO_WIDGET_FILES[0] ?? ""),
      join("/project/ios", "RakazoWidgets", plugin.DOZO_WIDGET_FILES[0] ?? ""),
    ]);
    const [file, text] = writes[0] ?? [];
    expect(file).toBe(join("/project/ios", "RakazoWidgets", "DozoWidgets.entitlements"));
    expect(text).toContain("<key>com.apple.security.application-groups</key>");
    expect(text).toContain("<string>group.dev.example.app</string>");
    for (const settings of [debug, release])
      expect(settings.CODE_SIGN_ENTITLEMENTS).toBe("RakazoWidgets/DozoWidgets.entitlements");
    expect(app.CODE_SIGN_ENTITLEMENTS).toBeUndefined();
  });

  it("stops the prebuild with a clear message when the widget target is not there yet", () => {
    const { plugin } = load();
    expect(() => plugin(project(false).config)).toThrow(/before .*with-app-intents/);
  });

  it("lists every fork Swift file of the widget folder, and only those", () => {
    const files = readdirSync(join(mobile, "ios-widgets")).filter((name) =>
      /^dozo-.*\.swift$/.test(name),
    );
    expect([...load().plugin.DOZO_WIDGET_FILES].sort()).toEqual(files.sort());
  });
});

describe("the app and the widget agree", () => {
  const module = read("modules/dozo-widget/ios/DozoWidgetModule.swift");
  const widget = read("ios-widgets/dozo-widget-snapshot.swift");
  const constant = (source: string, name: string) =>
    source.match(new RegExp(`static let ${name} = "([^"]+)"`))?.[1];

  it("on the file the app writes and the widget reads, in the same App Group", () => {
    expect(constant(module, "fileName")).toBeTruthy();
    expect(constant(widget, "fileName")).toBe(constant(module, "fileName"));
    expect(module).toContain('forSecurityApplicationGroupIdentifier: "group.\\(app)"');
    expect(widget).toContain('forSecurityApplicationGroupIdentifier: "group.\\(app)"');
  });

  it("on the widget kind the app reloads", () => {
    const kind = constant(module, "kind");
    expect(kind).toBeTruthy();
    expect(read("ios-widgets/dozo-waiting-widget.swift")).toContain(`static let kind = "${kind}"`);
  });

  it("on the snapshot's fields and version", () => {
    for (const field of ["generatedAt", "waitingCount", "workingCount", "needsAnswer", "accent"])
      expect(widget).toContain(`let ${field}`);
    expect(widget).toContain("static let version = 1");
  });
});

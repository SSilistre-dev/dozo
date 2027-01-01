import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, it } from "vitest";
import { addHomeScreen } from "./dozo-home-screen.js";
import { addPbxGroupWithOwnFiles } from "./pbx-group.js";
import { addNotificationExtension } from "./with-agent-notifications.js";

const require = createRequire(import.meta.url);
const plugins = require.resolve("expo/config-plugins");
const expoRoot = dirname(require.resolve("expo/package.json"));
const xcode = createRequire(require.resolve("@expo/config-plugins", { paths: [dirname(plugins)] }))(
  "xcode",
);
const mobile = join(import.meta.dirname, "..");
const read = (file) => readFileSync(join(mobile, file), "utf8");

it("puts each source in its target and the App Group in both extensions, once", () => {
  const directory = mkdtempSync(join(tmpdir(), "dozo-home-screen-"));
  try {
    const file = join(directory, "project.pbxproj");
    writeFileSync(
      file,
      execFileSync("tar", [
        "-xOf",
        join(expoRoot, "template.tgz"),
        "package/ios/HelloWorld.xcodeproj/project.pbxproj",
      ]),
    );
    const project = xcode.project(file);
    project.parseSync();
    const config = { ios: { bundleIdentifier: "test.example.app", buildNumber: "1" } };
    mkdirSync(join(directory, "HelloWorld"));
    addNotificationExtension(project, directory, config);
    // The widget target as with-app-intents.js adds it.
    const widget = project.addTarget("RakazoWidgets", "app_extension", "RakazoWidgets", "w");
    const group = addPbxGroupWithOwnFiles(
      project,
      ["Info.plist"],
      "RakazoWidgets",
      "RakazoWidgets",
    );
    project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup);
    project.addBuildPhase([], "PBXSourcesBuildPhase", "Sources", widget.uuid);
    mkdirSync(join(directory, "RakazoWidgets"));

    addHomeScreen(project, directory, "HelloWorld", config);
    addHomeScreen(project, directory, "HelloWorld", config);

    const targets = project.pbxNativeTargetSection();
    const uuid = (name) =>
      Object.keys(targets).find((key) => targets[key]?.name?.replaceAll?.('"', "") === name);
    const builds = project.pbxBuildFileSection();
    const references = project.pbxFileReferenceSection();
    const sources = (name) =>
      project.pbxSourcesBuildPhaseObj(uuid(name)).files.map(({ value }) => {
        const file = references[builds[value].fileRef];
        return basename(file.path.replaceAll('"', ""));
      });
    expect(sources("HelloWorld").filter((s) => s.startsWith("dozo-"))).toEqual([
      "dozo-new-chat-intent.swift",
    ]);
    expect(sources("RakazoWidgets")).toEqual([
      "dozo-waiting-widget.swift",
      "dozo-waiting-snapshot.swift",
    ]);
    expect(sources("AgentNotifications")).toEqual([
      "NotificationService.swift",
      "dozo-widget-push.swift",
      "dozo-waiting-snapshot.swift",
    ]);

    for (const target of ["RakazoWidgets", "AgentNotifications"]) {
      const entitlements = readFileSync(join(directory, target, `${target}.entitlements`), "utf8");
      expect(entitlements.split("<string>group.test.example.app</string>")).toHaveLength(2);
      const settings = Object.values(project.pbxXCBuildConfigurationSection()).filter(
        (entry) => entry.buildSettings?.PRODUCT_NAME?.replaceAll('"', "") === target,
      );
      expect(settings.length).toBeGreaterThan(0);
      for (const entry of settings) {
        expect(entry.buildSettings.CODE_SIGN_ENTITLEMENTS).toBe(`${target}/${target}.entitlements`);
      }
    }
    // The extension keeps the entitlement upstream gave it.
    expect(
      readFileSync(join(directory, "AgentNotifications/AgentNotifications.entitlements"), "utf8"),
    ).toContain("com.apple.developer.usernotifications.communication");

    writeFileSync(file, project.writeSync());
    expect(() => xcode.project(file).parseSync()).not.toThrow();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// Each side names the other by a string; a rename on one side would fail silently.
it("the app module, the widget and the Siri bridge agree on their shared names", () => {
  const module = read("modules/dozo-home-screen/ios/dozo-home-screen-module.swift");
  const snapshot = read("ios-widgets/dozo-waiting-snapshot.swift");
  for (const name of ['"dozo.waiting_widget"', '"DozoWaitingWidget"']) {
    expect(module).toContain(name);
    expect(snapshot).toContain(name);
  }
  expect(module).toContain('NSClassFromString("DozoSiriShortcuts")');
  expect(read("ios-intents/dozo-new-chat-intent.swift")).toContain("@objc(DozoSiriShortcuts)");
});

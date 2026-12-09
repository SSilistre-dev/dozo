// The waiting widget, its refresh from pushes and the New Chat Siri action. The widget and the
// notification extension are upstream's targets, so this plugin is listed before
// with-app-intents and with-agent-notifications in app.json: mods run last-listed first.
const fs = require("node:fs");
const path = require("node:path");
const { IOSConfig, withXcodeProject } = require("expo/config-plugins");

const MOBILE = path.join(__dirname, "..");
const WIDGET = "RakazoWidgets";
const NOTIFICATIONS = "AgentNotifications";
const APP_FILE = path.join(MOBILE, "ios-intents", "dozo-new-chat-intent.swift");
// Both extensions read and write the snapshot the app keeps in the App Group.
const SNAPSHOT = path.join(MOBILE, "ios-widgets", "dozo-waiting-snapshot.swift");
const TARGET_FILES = {
  [WIDGET]: [path.join(MOBILE, "ios-widgets", "dozo-waiting-widget.swift"), SNAPSHOT],
  [NOTIFICATIONS]: [
    path.join(MOBILE, "native", "notifications", "dozo-widget-push.swift"),
    SNAPSHOT,
  ],
};
const GROUPS = "com.apple.security.application-groups";

function addHomeScreen(project, root, name, config) {
  const appFile = path.basename(APP_FILE);
  fs.copyFileSync(APP_FILE, path.join(root, name, appFile));
  IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
    filepath: `${name}/${appFile}`,
    groupName: name,
    project,
  });

  const appGroup = `group.${config.ios.bundleIdentifier}`;
  for (const [target, files] of Object.entries(TARGET_FILES)) {
    const uuid = targetUuid(project, target);
    for (const source of files) {
      const filepath = path.basename(source);
      fs.copyFileSync(source, path.join(root, target, filepath));
      IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
        filepath,
        groupName: target,
        project,
        targetUuid: uuid,
      });
    }
    const entitlements = `${target}/${target}.entitlements`;
    addAppGroup(path.join(root, entitlements), appGroup);
    for (const settings of targetBuildSettings(project, uuid)) {
      settings.CODE_SIGN_ENTITLEMENTS = entitlements;
    }
  }
}

/** Quoted when the target was just added, bare when read back from an existing project. */
function targetUuid(project, name) {
  const targets = project.pbxNativeTargetSection();
  const uuid = Object.keys(targets).find(
    (key) => targets[key]?.name?.replaceAll?.('"', "") === name,
  );
  if (!uuid) {
    throw new Error(`No ${name} target: list dozo-home-screen before the plugin adding it.`);
  }
  return uuid;
}

function targetBuildSettings(project, uuid) {
  const target = project.pbxNativeTargetSection()[uuid];
  const lists = project.hash.project.objects.XCConfigurationList;
  const list = lists[target.buildConfigurationList];
  const settings = project.pbxXCBuildConfigurationSection();
  return list.buildConfigurations.map(({ value }) => settings[value].buildSettings);
}

/** Keeps what the file already grants (the notification extension's communication entitlement). */
function addAppGroup(file, appGroup) {
  const entry = `<key>${GROUPS}</key><array><string>${appGroup}</string></array>`;
  if (!fs.existsSync(file)) {
    fs.writeFileSync(
      file,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>${entry}</dict></plist>
`,
    );
    return;
  }
  const text = fs.readFileSync(file, "utf8");
  if (text.includes(GROUPS)) return;
  const end = text.lastIndexOf("</dict>");
  fs.writeFileSync(file, `${text.slice(0, end)}${entry}${text.slice(end)}`);
}

module.exports = (config) =>
  withXcodeProject(config, (config) => {
    const { platformProjectRoot, projectRoot } = config.modRequest;
    const name = IOSConfig.XcodeUtils.getProjectName(projectRoot);
    addHomeScreen(config.modResults, platformProjectRoot, name, config);
    return config;
  });
module.exports.addHomeScreen = addHomeScreen;

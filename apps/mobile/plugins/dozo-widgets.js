// The home-screen widget (dozo/mobile/README.md, Home-screen widget). Upstream's with-app-intents
// creates the widget extension for its Live Activities and compiles only the files it names; this
// adds the fork's widget sources to that target and gives the extension the App Group the app and
// the share extension already have, where the app writes what the widget shows.
//
// Expo runs the project mods of later plugins first, so app.json lists this one before
// with-app-intents: it then runs after the target exists, on a fresh prebuild as on an old one.
const fs = require("node:fs");
const path = require("node:path");
const { IOSConfig, withXcodeProject } = require("expo/config-plugins");

const WIDGET_TARGET = "RakazoWidgets";
const WIDGETS = path.join(__dirname, "..", "ios-widgets");
const ENTITLEMENTS = "DozoWidgets.entitlements";
const DOZO_WIDGET_FILES = [
  "dozo-widget-art.swift",
  "dozo-widget-snapshot.swift",
  "dozo-widget-views.swift",
  "dozo-waiting-widget.swift",
];

function withDozoWidgets(config) {
  return withXcodeProject(config, (config) => {
    const project = config.modResults;
    const root = config.modRequest.platformProjectRoot;
    const widget = widgetTarget(project);
    for (const filepath of DOZO_WIDGET_FILES) {
      fs.copyFileSync(path.join(WIDGETS, filepath), path.join(root, WIDGET_TARGET, filepath));
      IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
        filepath,
        groupName: WIDGET_TARGET,
        project,
        targetUuid: widget,
      });
    }
    fs.writeFileSync(
      path.join(root, WIDGET_TARGET, ENTITLEMENTS),
      entitlements(`group.${config.ios.bundleIdentifier}`),
    );
    for (const settings of buildSettings(project, widget)) {
      settings.CODE_SIGN_ENTITLEMENTS = `${WIDGET_TARGET}/${ENTITLEMENTS}`;
    }
    return config;
  });
}

/** The widget target's id. Targets the xcode library adds keep their names in quotes. */
function widgetTarget(project) {
  const targets = project.pbxNativeTargetSection();
  const uuid = Object.keys(targets).find(
    (key) => targets[key]?.name?.replaceAll?.('"', "") === WIDGET_TARGET,
  );
  if (!uuid) {
    throw new Error(
      "dozo-widgets: the widget target is missing; list this plugin before ./plugins/with-app-intents in app.json.",
    );
  }
  return uuid;
}

function buildSettings(project, uuid) {
  const list =
    project.hash.project.objects.XCConfigurationList[
      project.pbxNativeTargetSection()[uuid].buildConfigurationList
    ];
  const settings = project.pbxXCBuildConfigurationSection();
  return list.buildConfigurations.map(({ value }) => settings[value].buildSettings);
}

function entitlements(appGroup) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.application-groups</key>
  <array>
    <string>${appGroup}</string>
  </array>
</dict>
</plist>
`;
}

module.exports = withDozoWidgets;
module.exports.DOZO_WIDGET_FILES = DOZO_WIDGET_FILES;

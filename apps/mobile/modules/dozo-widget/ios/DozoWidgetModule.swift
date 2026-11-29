import ExpoModulesCore
import WidgetKit

/// Hands the home-screen widget what it shows: a small JSON file in the App Group the app and the
/// widget share (`group.<app id>`), then asks the widget to redraw. The JavaScript side
/// (apps/mobile/lib/dozo-widget.ts) decides when, and builds the file's content.
public final class DozoWidgetModule: Module {
  /// The widget's kind (apps/mobile/ios-widgets/dozo-waiting-widget.swift).
  static let kind = "DozoWaitingWidget"
  /// The file the widget reads (apps/mobile/ios-widgets/dozo-widget-snapshot.swift).
  static let fileName = "dozo-widget.json"

  public func definition() -> ModuleDefinition {
    Name("DozoWidget")

    // False when the App Group has no container: the group is not assigned to the app.
    AsyncFunction("write") { (json: String) throws -> Bool in
      guard let file = DozoWidgetModule.file else { return false }
      // Readable once the phone has been unlocked after a restart, so the Lock Screen widget can
      // draw while it is locked again.
      try Data(json.utf8).write(
        to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      WidgetCenter.shared.reloadTimelines(ofKind: DozoWidgetModule.kind)
      return true
    }.runOnQueue(.main)

    AsyncFunction("clear") { () throws -> Bool in
      guard let file = DozoWidgetModule.file else { return false }
      if FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) {
        try FileManager.default.removeItem(at: file)
      }
      WidgetCenter.shared.reloadTimelines(ofKind: DozoWidgetModule.kind)
      return true
    }.runOnQueue(.main)
  }

  private static var file: URL? {
    guard let app = Bundle.main.bundleIdentifier,
      let container = FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: "group.\(app)")
    else { return nil }
    return container.appending(path: fileName)
  }
}

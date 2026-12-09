import ExpoModulesCore
import UIKit
import WidgetKit

/// Read by the widget and the notification extension: ios-widgets/dozo-waiting-snapshot.swift.
private let snapshotKey = "dozo.waiting_widget"
private let widgetKind = "DozoWaitingWidget"

/// The quick action that opened the app: handed to JS while it listens, else kept until it asks.
enum DozoShortcuts {
  private static let lock = NSLock()
  private static var pending: String?
  private static var deliver: ((String) -> Void)?

  static func received(_ item: UIApplicationShortcutItem) {
    guard let url = item.userInfo?["url"] as? String else { return }
    let handler = lock.withLock {
      if deliver == nil { pending = url }
      return deliver
    }
    handler?(url)
  }

  static func take() -> String? {
    lock.withLock {
      defer { pending = nil }
      return pending
    }
  }

  static func listen(_ handler: ((String) -> Void)?) {
    lock.withLock { deliver = handler }
  }
}

/// Created at launch, before JS exists: a cold start by a quick action arrives in the launch options.
public class DozoShortcutSubscriber: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    if let item = launchOptions?[.shortcutItem] as? UIApplicationShortcutItem {
      DozoShortcuts.received(item)
    }
    return true
  }

  public func application(_ application: UIApplication, performActionFor shortcutItem: UIApplicationShortcutItem, completionHandler: @escaping (Bool) -> Void) {
    DozoShortcuts.received(shortcutItem)
    completionHandler(true)
  }
}

struct ShortcutItem: Record {
  @Field var id: String = ""
  @Field var title: String = ""
  @Field var subtitle: String?
  @Field var url: String = ""
  @Field var icon: String = ""
}

public final class DozoHomeScreenModule: Module {
  public func definition() -> ModuleDefinition {
    Name("DozoHomeScreen")
    Events("onShortcut")

    OnStartObserving {
      DozoShortcuts.listen { [weak self] url in self?.sendEvent("onShortcut", ["url": url]) }
    }
    OnStopObserving {
      DozoShortcuts.listen(nil)
    }

    // Reloads only on a change: the system budgets widget reloads.
    Function("setWidgetSnapshot") { (json: String) in
      guard let app = Bundle.main.bundleIdentifier,
        let shared = UserDefaults(suiteName: "group.\(app)"),
        shared.string(forKey: snapshotKey) != json
      else { return }
      shared.set(json, forKey: snapshotKey)
      WidgetCenter.shared.reloadTimelines(ofKind: widgetKind)
    }

    AsyncFunction("setShortcutItems") { (items: [ShortcutItem]) in
      UIApplication.shared.shortcutItems = items.map {
        UIApplicationShortcutItem(
          type: $0.id, localizedTitle: $0.title, localizedSubtitle: $0.subtitle,
          icon: UIApplicationShortcutIcon(
            systemImageName: $0.icon == "approval" ? "checkmark.circle" : "square.and.pencil"),
          userInfo: ["url": $0.url as NSString])
      }
    }.runOnQueue(.main)

    Function("takePendingShortcutUrl") { () -> String? in
      DozoShortcuts.take()
    }

    // App Intents are compiled into the app target, which this pod cannot import:
    // ios-intents/dozo-new-chat-intent.swift registers the class under this name.
    Function("refreshSiriShortcuts") {
      let bridge: AnyObject? = NSClassFromString("DozoSiriShortcuts")
      let refresh = NSSelectorFromString("refresh")
      if bridge?.responds(to: refresh) == true { _ = bridge?.perform(refresh) }
    }
  }
}

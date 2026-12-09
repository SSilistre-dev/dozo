import Foundation
import WidgetKit

/// What the app last wrote for the waiting widget (lib/dozo-home-screen-native.ts), in the App Group.
struct DozoWaitingSnapshot: Codable {
  var signedIn: Bool
  var approvals: Int
  var unreadChats: Int
  var approvalsUrl: String
  var inboxUrl: String

  static let signedOut = DozoWaitingSnapshot(
    signedIn: false, approvals: 0, unreadChats: 0, approvalsUrl: "", inboxUrl: "")
}

/// Shared by the widget and the notification extension; the app's module writes the same key.
enum DozoWaitingStore {
  static let kind = "DozoWaitingWidget"
  private static let key = "dozo.waiting_widget"

  /// The group is named after the app; an extension's id is the app's plus one more part.
  private static var shared: UserDefaults? {
    guard let id = Bundle.main.bundleIdentifier else { return nil }
    let app = Bundle.main.bundleURL.pathExtension == "appex"
      ? id.components(separatedBy: ".").dropLast().joined(separator: ".") : id
    return UserDefaults(suiteName: "group.\(app)")
  }

  static func load() -> DozoWaitingSnapshot? {
    guard let data = shared?.string(forKey: key)?.data(using: .utf8) else { return nil }
    return try? JSONDecoder().decode(DozoWaitingSnapshot.self, from: data)
  }

  static func save(_ snapshot: DozoWaitingSnapshot) {
    guard let data = try? JSONEncoder().encode(snapshot) else { return }
    shared?.set(String(decoding: data, as: UTF8.self), forKey: key)
    WidgetCenter.shared.reloadTimelines(ofKind: kind)
  }
}

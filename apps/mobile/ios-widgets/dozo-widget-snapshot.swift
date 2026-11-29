import Foundation

/// What the app last wrote for the home-screen widget (apps/mobile/lib/dozo-widget-snapshot.ts
/// builds it, modules/dozo-widget writes it). Its words come from the app's catalog in the app's
/// language, so the widget translates nothing itself.
struct DozoWidgetSnapshot: Decodable {
  static let version = 1
  static let fileName = "dozo-widget.json"

  struct Bot: Decodable, Hashable {
    let botId: String
    let spaceId: String
    let name: String
    /// One of the six drawings in `DozoArt.characters`.
    let character: String
    /// `#rrggbb`, or nil for a white bot, drawn in the ink alone.
    let accent: String?
    /// The chat row's preview; empty for a bot at work.
    let line: String
    /// Milliseconds since 1970.
    let at: Double?

    var date: Date? { at.map { Date(timeIntervalSince1970: $0 / 1000) } }
  }

  struct Labels: Decodable {
    let needsAnswer: String
    let working: String
  }

  let version: Int
  let generatedAt: Double
  let locale: String
  let labels: Labels
  let waitingCount: Int
  let workingCount: Int
  let waiting: [Bot]
  let working: [Bot]
  let others: [Bot]

  var generated: Date { Date(timeIntervalSince1970: generatedAt / 1000) }

  /// Nil when the app has not written one (never opened, signed out) or wrote another version.
  static func load() -> DozoWidgetSnapshot? {
    guard let file, let data = try? Data(contentsOf: file),
      let snapshot = try? JSONDecoder().decode(DozoWidgetSnapshot.self, from: data),
      snapshot.version == version
    else { return nil }
    return snapshot
  }

  private static var file: URL? {
    // The widget extension is <app>.widgets, and the App Group is group.<app>.
    let suffix = ".widgets"
    guard let bundle = Bundle.main.bundleIdentifier, bundle.hasSuffix(suffix) else { return nil }
    let app = String(bundle.dropLast(suffix.count))
    guard
      let container = FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: "group.\(app)")
    else { return nil }
    return container.appending(path: fileName)
  }
}

typealias DozoBot = DozoWidgetSnapshot.Bot

/// What one moment of the timeline shows. Only the app updates the file, so after a while without
/// it nobody is still called "Working…": those bots join the rest. A question still waits until
/// the app learns it was answered.
struct DozoWidgetState {
  let snapshot: DozoWidgetSnapshot
  let stale: Bool

  var labels: DozoWidgetSnapshot.Labels { snapshot.labels }
  var waiting: [DozoBot] { snapshot.waiting }
  var waitingCount: Int { snapshot.waitingCount }
  var working: [DozoBot] { stale ? [] : snapshot.working }
  var workingCount: Int { stale ? 0 : snapshot.workingCount }
  var others: [DozoBot] { stale ? snapshot.working + snapshot.others : snapshot.others }
}

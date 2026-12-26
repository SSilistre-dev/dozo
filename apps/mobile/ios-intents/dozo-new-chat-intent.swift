import AppIntents
import Foundation
import UIKit

/// Starts a new chat with a bot through the app's own link (app/dozo-new-chat.tsx).
struct NewChatIntent: AppIntent {
  static let title: LocalizedStringResource = "New Chat"
  static let description = IntentDescription("Start a new chat with a bot.")
  static let openAppWhenRun = true

  @Parameter(title: "Bot")
  var bot: BotEntity

  @MainActor
  func perform() async throws -> some IntentResult {
    // The router reads the host as the route, as it does for dozo://pair.
    var link = URLComponents(string: "dozo://dozo-new-chat")
    link?.queryItems = [
      URLQueryItem(name: "botId", value: bot.botId),
      URLQueryItem(name: "spaceId", value: bot.spaceId),
    ]
    if let url = link?.url { await UIApplication.shared.open(url) }
    return .result()
  }
}

/// Lets modules/dozo-home-screen, a pod that cannot import the app target, refresh the bots
/// Siri offers in its phrases after they change.
@objc(DozoSiriShortcuts)
final class DozoSiriShortcuts: NSObject {
  @objc static func refresh() {
    RakazoShortcuts.updateAppShortcutParameters()
  }
}

/// The intents' requests, answering a network failure with an error Siri and Shortcuts can show.
/// A URLError carries its URLSession task, which the system cannot send back to them: a query or
/// action that threw one ended the app, as every bot query did on a paired phone, whose server only
/// JavaScript's relay reaches. The reply feed maps its own (brand.json).
struct DozoIntentTransport {
  let session: URLSession

  init(_ session: URLSession) { self.session = session }

  func data(for request: URLRequest) async throws -> (Data, URLResponse) {
    do {
      return try await session.data(for: request)
    } catch {
      throw MessageBotError.server(nil)
    }
  }
}

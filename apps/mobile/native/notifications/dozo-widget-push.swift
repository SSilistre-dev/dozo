import UserNotifications

/// Keeps the waiting widget's counts current while the app is closed: the push's badge is the
/// unread chats, `dozoApprovals` the approvals. Links and sign-in stay as the app last wrote them.
enum DozoWidgetPush {
  static func update(from content: UNNotificationContent) {
    guard let saved = DozoWaitingStore.load(), saved.signedIn else { return }
    let data = content.userInfo["body"] as? [AnyHashable: Any] ?? content.userInfo
    var next = saved
    if let badge = content.badge { next.unreadChats = badge.intValue }
    if let approvals = data["dozoApprovals"] as? NSNumber { next.approvals = approvals.intValue }
    if next.unreadChats != saved.unreadChats || next.approvals != saved.approvals {
      DozoWaitingStore.save(next)
    }
  }
}

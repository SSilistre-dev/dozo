import SwiftUI
import WidgetKit

struct DozoWaitingEntry: TimelineEntry {
  let date: Date
  let snapshot: DozoWaitingSnapshot
}

/// The app and pushes rewrite the snapshot and reload the widget, so it never asks on its own.
struct DozoWaitingProvider: TimelineProvider {
  func placeholder(in context: Context) -> DozoWaitingEntry {
    DozoWaitingEntry(
      date: .now,
      snapshot: DozoWaitingSnapshot(
        signedIn: true, approvals: 2, unreadChats: 3, approvalsUrl: "", inboxUrl: ""))
  }

  func getSnapshot(in context: Context, completion: @escaping (DozoWaitingEntry) -> Void) {
    completion(current())
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<DozoWaitingEntry>) -> Void) {
    completion(Timeline(entries: [current()], policy: .never))
  }

  private func current() -> DozoWaitingEntry {
    DozoWaitingEntry(date: .now, snapshot: DozoWaitingStore.load() ?? .signedOut)
  }
}

/// Approvals waiting for you and unread chats, on the Home and Lock Screen.
struct DozoWaitingWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: DozoWaitingStore.kind, provider: DozoWaitingProvider()) { entry in
      DozoWaitingView(snapshot: entry.snapshot)
        .containerBackground(Color(white: 20 / 255), for: .widget)
    }
    .configurationDisplayName("Waiting")
    .description("Approvals and unread chats.")
    .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular])
  }
}

private struct DozoWaitingView: View {
  @Environment(\.widgetFamily) private var family
  let snapshot: DozoWaitingSnapshot

  var body: some View {
    content.widgetURL(
      URL(string: snapshot.signedIn && snapshot.approvals > 0 ? snapshot.approvalsUrl : snapshot.inboxUrl))
  }

  @ViewBuilder
  private var content: some View {
    if !snapshot.signedIn {
      if family == .accessoryCircular {
        Image(systemName: "person.crop.circle").font(.title2)
          .accessibilityLabel(Text("Sign in to see what is waiting."))
      } else {
        Text("Sign in to see what is waiting.").font(.footnote).foregroundStyle(Color.muted)
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
      }
    } else {
      switch family {
      case .systemMedium: medium
      case .accessoryRectangular: rectangular
      case .accessoryCircular: circular
      default: small
      }
    }
  }

  private var small: some View {
    VStack(alignment: .leading, spacing: 0) {
      appMark(size: 22)
      Spacer(minLength: 0)
      count(snapshot.approvals, "Approvals")
      count(snapshot.unreadChats, "Unread chats").padding(.top, 6)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var medium: some View {
    HStack(alignment: .top, spacing: 16) {
      appMark(size: 28)
      VStack(spacing: 0) {
        row(snapshot.approvals, "Approvals", "checkmark.circle", snapshot.approvalsUrl)
        Divider().overlay(Color.white.opacity(0.12))
        row(snapshot.unreadChats, "Unread chats", "bubble.left", snapshot.inboxUrl)
      }
    }
  }

  private var rectangular: some View {
    VStack(alignment: .leading, spacing: 2) {
      line(snapshot.approvals, "Approvals", "checkmark.circle")
      line(snapshot.unreadChats, "Unread chats", "bubble.left")
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var circular: some View {
    ZStack {
      AccessoryWidgetBackground()
      VStack(spacing: 0) {
        Image(systemName: "checkmark.circle").font(.caption)
        Text("\(snapshot.approvals)").font(.title3.weight(.semibold))
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text("Approvals"))
    .accessibilityValue(Text("\(snapshot.approvals)"))
  }

  private func count(_ value: Int, _ label: LocalizedStringKey) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("\(value)").font(.system(size: 24, weight: .semibold)).foregroundStyle(.white)
        .contentTransition(.numericText())
      Text(label).font(.caption).foregroundStyle(Color.muted)
    }
  }

  private func line(_ value: Int, _ label: LocalizedStringKey, _ symbol: String) -> some View {
    HStack(spacing: 6) {
      Image(systemName: symbol)
      Text("\(value)").font(.headline)
      Text(label)
    }
    .lineLimit(1)
  }

  @ViewBuilder
  private func row(_ value: Int, _ label: LocalizedStringKey, _ symbol: String, _ link: String) -> some View {
    let content = HStack {
      Label(label, systemImage: symbol).font(.subheadline).foregroundStyle(Color.muted)
      Spacer()
      Text("\(value)").font(.title2.weight(.semibold)).foregroundStyle(.white)
    }
    .frame(maxHeight: .infinity)
    if let url = URL(string: link) {
      Link(destination: url) { content }
    } else {
      content
    }
  }
}

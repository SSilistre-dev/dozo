import SwiftUI
import WidgetKit

/// "Waiting on you": the bots that need an answer first, then the ones at work, on the Home
/// Screen and the Lock Screen. The app writes what it shows (dozo-widget-snapshot.swift) and
/// asks it to redraw; the widget reads the file and nothing else, and offers no actions: a tap
/// opens the app or a bot's chat.
struct DozoWaitingWidget: Widget {
  static let kind = "DozoWaitingWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: Self.kind, provider: DozoWaitingProvider()) { entry in
      DozoWaitingView(entry: entry)
    }
    .configurationDisplayName(DozoWidgetCopy.name)
    .description(DozoWidgetCopy.description)
    .supportedFamilies([
      .systemSmall, .systemMedium, .systemLarge,
      .accessoryCircular, .accessoryRectangular, .accessoryInline,
    ])
  }
}

/// The widget gallery's name and description, the widget's only words of its own. The gallery is
/// shown in the phone's language, and the extension has no catalog, so both languages are here.
enum DozoWidgetCopy {
  private static var turkish: Bool { Locale.preferredLanguages.first?.hasPrefix("tr") ?? false }
  static var name: String { turkish ? "Seni bekleyenler" : "Waiting on you" }
  static var description: String {
    turkish
      ? "Önce yanıt bekleyen botlar, sonra çalışanlar."
      : "Bots that need an answer first, then the ones at work."
  }
}

struct DozoWaitingEntry: TimelineEntry {
  let date: Date
  /// Nil while there is no snapshot: the widget shows the app's mark and nothing personal.
  let state: DozoWidgetState?
}

/// One entry now; a second when the bots at work go stale, and one at midnight so a time shown as
/// an hour turns into a weekday. Nothing else changes without the app, which reloads the widget
/// whenever it writes, so the timeline never asks to be reloaded.
struct DozoWaitingProvider: TimelineProvider {
  /// How long the app's word that a bot is at work holds without the app writing again.
  static let staleAfter: TimeInterval = 2 * 60 * 60

  func placeholder(in context: Context) -> DozoWaitingEntry {
    DozoWaitingEntry(date: .now, state: nil)
  }

  func getSnapshot(in context: Context, completion: @escaping (DozoWaitingEntry) -> Void) {
    completion(entry(at: .now, DozoWidgetSnapshot.load()))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<DozoWaitingEntry>) -> Void) {
    let now = Date.now
    let snapshot = DozoWidgetSnapshot.load()
    var dates = [now]
    if let snapshot {
      let stale = snapshot.generated.addingTimeInterval(Self.staleAfter)
      if snapshot.workingCount > 0, stale > now { dates.append(stale) }
      if let midnight = Calendar.current.date(
        byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: now))
      {
        dates.append(midnight)
      }
    }
    let entries = dates.sorted().map { entry(at: $0, snapshot) }
    completion(Timeline(entries: entries, policy: .never))
  }

  private func entry(at date: Date, _ snapshot: DozoWidgetSnapshot?) -> DozoWaitingEntry {
    DozoWaitingEntry(
      date: date,
      state: snapshot.map {
        DozoWidgetState(snapshot: $0, stale: date >= $0.generated.addingTimeInterval(Self.staleAfter))
      })
  }
}

struct DozoWaitingView: View {
  let entry: DozoWaitingEntry
  @Environment(\.widgetFamily) private var family

  var body: some View {
    content.containerBackground(for: .widget) {
      switch family {
      case .systemSmall, .systemMedium, .systemLarge: Color.dozoWidgetBackground
      default: Color.clear
      }
    }
  }

  @ViewBuilder
  private var content: some View {
    if let state = entry.state {
      Group {
        switch family {
        case .systemMedium: DozoMediumView(state: state)
        case .systemLarge: DozoLargeView(state: state)
        case .accessoryCircular: DozoCircularView(state: state)
        case .accessoryRectangular: DozoRectangularView(state: state)
        case .accessoryInline: DozoInlineView(state: state)
        default: DozoSmallView(state: state)
        }
      }
      // Times in the app's language, like the words beside them.
      .environment(\.locale, Locale(identifier: state.snapshot.locale))
    } else {
      DozoMarkView(family: family)
    }
  }
}

/// No snapshot (signed out, or the app not opened yet): the app's mark alone.
struct DozoMarkView: View {
  let family: WidgetFamily

  var body: some View {
    switch family {
    case .accessoryInline:
      EmptyView()
    case .accessoryCircular:
      ZStack {
        AccessoryWidgetBackground()
        appMark(size: 30)
      }
    case .accessoryRectangular:
      appMark(size: 30)
    default:
      appMark(size: 44)
    }
  }
}

// MARK: Home Screen

struct DozoSmallView: View {
  let state: DozoWidgetState

  var body: some View {
    if state.waitingCount > 0 {
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .top) {
          DozoCount(value: state.waitingCount)
          Spacer(minLength: 4)
          DozoSeal()
        }
        Spacer(minLength: 4)
        DozoFaceStack(bots: state.waiting, status: .waiting, size: 30).padding(.bottom, 4)
        names(state.waiting)
        Text(state.labels.needsAnswer).font(.system(size: 14)).foregroundStyle(.secondary)
          .lineLimit(1)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
      .widgetURL(dozoChatLink(state.waiting.first))
    } else if state.workingCount > 0 {
      VStack(alignment: .leading, spacing: 0) {
        DozoFaceStack(bots: state.working, status: .working, size: 40)
        Spacer(minLength: 4)
        names(state.working)
        Text(state.labels.working).font(.system(size: 14)).foregroundStyle(.secondary).lineLimit(1)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
      .widgetURL(dozoChatLink(state.working.first))
    } else {
      DozoDragon(width: 126).frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }

  private func names(_ bots: [DozoBot]) -> some View {
    Text(dozoNames(bots)).font(.system(size: 15, weight: .semibold)).lineLimit(1)
      .privacySensitive()
  }
}

struct DozoMediumView: View {
  let state: DozoWidgetState

  var body: some View {
    if state.waitingCount > 0 {
      HStack(alignment: .top, spacing: 14) {
        VStack(spacing: 10) {
          DozoCount(value: state.waitingCount)
          DozoSeal()
        }
        .frame(width: 44)
        .padding(.top, 2)
        VStack(alignment: .leading, spacing: 9) {
          ForEach(Array(state.waiting.prefix(2)), id: \.self) { bot in
            DozoRow(bot: bot, status: .waiting, labels: state.labels, faceSize: 30, lines: 1)
          }
          Spacer(minLength: 0)
          if !state.working.isEmpty { workingStrip }
        }
      }
    } else if state.workingCount > 0 {
      VStack(alignment: .leading, spacing: 14) {
        ForEach(Array((state.working + state.others).prefix(3)), id: \.self) { bot in
          DozoRow(bot: bot, status: status(of: bot), labels: state.labels, faceSize: 30)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    } else {
      DozoDragon(width: 190).frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }

  private var workingStrip: some View {
    VStack(alignment: .leading, spacing: 8) {
      Rectangle().fill(.quaternary).frame(height: 0.5)
      HStack(spacing: 8) {
        DozoFaceStack(bots: state.working, status: .working, size: 20)
        Text(verbatim: "\(dozoNames(state.working)) · \(state.labels.working)")
          .font(.system(size: 13)).foregroundStyle(.secondary).lineLimit(1)
          .privacySensitive()
      }
    }
  }

  private func status(of bot: DozoBot) -> DozoStatus {
    state.working.contains(bot) ? .working : .idle
  }
}

struct DozoLargeView: View {
  let state: DozoWidgetState

  var body: some View {
    if state.waitingCount == 0, state.workingCount == 0 {
      VStack(spacing: 18) {
        DozoDragon(width: 250)
        HStack(spacing: 8) {
          ForEach(state.others, id: \.self) { bot in
            DozoBotFace(bot: bot, status: .idle, size: 30, asleep: true)
          }
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    } else {
      VStack(alignment: .leading, spacing: 12) {
        if state.waitingCount > 0 {
          HStack(spacing: 10) {
            DozoCount(value: state.waitingCount)
            DozoSeal()
            Text(state.labels.needsAnswer).font(.system(size: 15)).foregroundStyle(.secondary)
              .lineLimit(1).padding(.leading, 2)
          }
        }
        // A question's own words get two lines while there is room: two waiting at most.
        let twoLines = state.waiting.count <= 2
        ForEach(state.waiting, id: \.self) { bot in
          DozoRow(
            bot: bot, status: .waiting, labels: state.labels, faceSize: twoLines ? 36 : 28,
            lines: twoLines ? 2 : 0)
        }
        ForEach(state.working, id: \.self) { bot in
          DozoRow(bot: bot, status: .working, labels: state.labels, faceSize: 28)
        }
        ForEach(state.others, id: \.self) { bot in
          DozoRow(bot: bot, status: .idle, labels: state.labels, faceSize: 28)
        }
        Spacer(minLength: 0)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
  }
}

/// A bot's row: its face, its name, then what it says. `lines` 0 puts what it says beside the
/// name ("Needs an answer" for a question); 1 or 2 put the question's own words under it.
struct DozoRow: View {
  let bot: DozoBot
  let status: DozoStatus
  let labels: DozoWidgetSnapshot.Labels
  let faceSize: CGFloat
  var lines = 0

  var body: some View {
    if let link = dozoChatLink(bot) {
      Link(destination: link) { row }
    } else {
      row
    }
  }

  private var row: some View {
    HStack(alignment: .top, spacing: 10) {
      DozoBotFace(bot: bot, status: status, size: faceSize)
      VStack(alignment: .leading, spacing: 2) {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          Text(bot.name).font(.system(size: 15, weight: .semibold)).lineLimit(1).layoutPriority(1)
          if lines == 0 {
            Text(beside).font(.system(size: 14)).foregroundStyle(.secondary).lineLimit(1)
          }
          Spacer(minLength: 4)
          if status != .working, let date = bot.date { DozoTime(date: date) }
        }
        if lines > 0 {
          Text(bot.line.isEmpty ? labels.needsAnswer : bot.line)
            .font(.system(size: 13.5)).foregroundStyle(.secondary).lineLimit(lines)
        }
      }
    }
    .privacySensitive()
  }

  private var beside: String {
    switch status {
    case .waiting: labels.needsAnswer
    case .working: labels.working
    case .idle: bot.line
    }
  }
}

// MARK: Lock Screen

struct DozoCircularView: View {
  let state: DozoWidgetState

  var body: some View {
    ZStack {
      AccessoryWidgetBackground()
      if state.waitingCount > 0 {
        VStack(spacing: 1) {
          DozoSeal(size: 18)
          DozoCount(value: state.waitingCount, size: 22)
        }
      } else if let bot = state.working.first {
        DozoFace(character: bot.character, accent: nil, size: 40)
      } else {
        DozoDragon(width: 54)
      }
    }
    .widgetURL(dozoChatLink(state.waiting.first ?? state.working.first))
  }
}

struct DozoRectangularView: View {
  let state: DozoWidgetState

  var body: some View {
    Group {
      if state.waitingCount > 0 {
        VStack(alignment: .leading, spacing: 0) {
          HStack(spacing: 6) {
            DozoSeal(size: 16)
            DozoCount(value: state.waitingCount, size: 16)
          }
          Text(dozoNames(state.waiting)).font(.system(size: 15, weight: .semibold)).lineLimit(1)
            .privacySensitive()
          Text(state.labels.needsAnswer).font(.system(size: 13)).foregroundStyle(.secondary)
            .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      } else if state.workingCount > 0 {
        HStack(spacing: 8) {
          DozoFaceStack(bots: state.working, status: .idle, size: 26, limit: 2)
          VStack(alignment: .leading, spacing: 0) {
            Text(dozoNames(state.working)).font(.system(size: 15, weight: .semibold))
              .lineLimit(1).privacySensitive()
            Text(state.labels.working).font(.system(size: 13)).foregroundStyle(.secondary)
              .lineLimit(1)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      } else {
        DozoDragon(width: 110).frame(maxWidth: .infinity)
      }
    }
    .widgetURL(dozoChatLink(state.waiting.first ?? state.working.first))
  }
}

struct DozoInlineView: View {
  let state: DozoWidgetState

  var body: some View {
    if state.waitingCount > 0 {
      Text(verbatim: "\(state.waitingCount) · \(dozoNames(state.waiting))").privacySensitive()
    } else if state.workingCount > 0 {
      Text(verbatim: "\(dozoNames(state.working)) · \(state.labels.working)").privacySensitive()
    } else {
      EmptyView()
    }
  }
}

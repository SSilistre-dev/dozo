import SwiftUI
import UIKit
import WidgetKit

// The pieces the home-screen widget is drawn from: the bots' faces, the sleeping dragon, the
// unstamped seal and the colours. The drawings themselves are generated (dozo-widget-art.swift).

extension Color {
  /// A fixed colour from `0xRRGGBB`.
  init(dozoHex value: UInt32) {
    self.init(
      red: Double((value >> 16) & 0xFF) / 255,
      green: Double((value >> 8) & 0xFF) / 255,
      blue: Double(value & 0xFF) / 255)
  }

  /// A bot's colour as the app sends it (`#rrggbb`), or nil.
  init?(dozoHexString text: String?) {
    guard let text, text.hasPrefix("#"), text.count == 7, let value = UInt32(text.dropFirst(), radix: 16)
    else { return nil }
    self.init(dozoHex: value)
  }

  static func dozo(light: UInt32, dark: UInt32) -> Color {
    Color(
      uiColor: UIColor { traits in
        UIColor(Color(dozoHex: traits.userInterfaceStyle == .dark ? dark : light))
      })
  }

  /// The widget's surface: the app icon's tile in the dark, the light page by day.
  static let dozoWidgetBackground = Color.dozo(light: 0xFDFDFC, dark: 0x161616)
  /// A bot waiting on you: a filled dot. At work: a ring. The shapes differ, so one tint keeps them apart.
  static let dozoWaitingMark = Color.dozo(light: 0xB0852F, dark: 0xC9A25A)
  static let dozoWorkingMark = Color.dozo(light: 0x3F8A5C, dark: 0x5FA77A)
  /// The brand mark's red, the dragon's visor night blue and the cream of its closed eyes.
  static let dozoRed = Color(dozoHex: 0xC8372D)
  static let dozoBand = Color(dozoHex: 0x1F2A44)
  static let dozoLid = Color(dozoHex: 0xF4F3F0)
}

/// Reads the generator's path text: absolute M, L, C, Q and Z separated by spaces.
func dozoPath(_ d: String) -> Path {
  let tokens = d.split(separator: " ")
  var path = Path()
  var at = 0
  func point(_ offset: Int) -> CGPoint {
    let x = at + offset < tokens.count ? Double(tokens[at + offset]) ?? 0 : 0
    let y = at + offset + 1 < tokens.count ? Double(tokens[at + offset + 1]) ?? 0 : 0
    return CGPoint(x: x, y: y)
  }
  while at < tokens.count {
    switch tokens[at] {
    case "M":
      path.move(to: point(1))
      at += 3
    case "L":
      path.addLine(to: point(1))
      at += 3
    case "C":
      path.addCurve(to: point(5), control1: point(1), control2: point(3))
      at += 7
    case "Q":
      path.addQuadCurve(to: point(3), control: point(1))
      at += 5
    case "Z":
      path.closeSubpath()
      at += 1
    default:
      at += 1
    }
  }
  return path
}

/// One art path in a canvas of its own units, scaled to fit and centred in the frame. Eyes can be
/// squeezed toward their middle line, which is how a sleeping face closes them.
struct DozoArtPath: Shape {
  let d: String
  let canvas: CGSize
  var squeezeY: CGFloat = 0
  var squeeze: CGFloat = 1

  func path(in rect: CGRect) -> Path {
    var path = dozoPath(d)
    if squeeze != 1 {
      path = path.applying(
        CGAffineTransform(translationX: 0, y: squeezeY * (1 - squeeze)).scaledBy(x: 1, y: squeeze))
    }
    let k = min(rect.width / canvas.width, rect.height / canvas.height)
    let dx = rect.minX + (rect.width - canvas.width * k) / 2
    let dy = rect.minY + (rect.height - canvas.height * k) / 2
    return path.applying(CGAffineTransform(translationX: dx, y: dy).scaledBy(x: k, y: k))
  }
}

enum DozoStatus { case waiting, working, idle }

/// A bot's face: the head and eyes in the ink, the accessory in its colour (the tinted Home
/// Screen and the Lock Screen give the accessory the tint), eyes half shut when it sleeps.
struct DozoFace: View {
  let character: String
  let accent: Color?
  let size: CGFloat
  var asleep = false

  var body: some View {
    let art = DozoArt.characters[character] ?? DozoArt.characters["sora"]
    let k = size / DozoArt.canvas
    ZStack {
      if let art {
        ForEach(Array(art.shapes.enumerated()), id: \.offset) { _, shape in
          layer(shape, eyeCenterY: art.eyeCenterY, k: k)
        }
      }
    }
    .frame(width: size, height: size)
    .opacity(asleep ? 0.62 : 1)
    .accessibilityHidden(true)
  }

  @ViewBuilder
  private func layer(_ shape: DozoArtShape, eyeCenterY: CGFloat, k: CGFloat) -> some View {
    let path = DozoArtPath(
      d: shape.d, canvas: CGSize(width: DozoArt.canvas, height: DozoArt.canvas),
      squeezeY: eyeCenterY, squeeze: shape.eyes && asleep ? DozoArt.sleepScale : 1)
    switch shape.paint {
    case .line:
      path.stroke(Color.primary, style: StrokeStyle(lineWidth: shape.width * k, lineCap: .round))
        .widgetAccentable(shape.eyes)
    case .accent:
      path.fill(accent ?? Color.primary, style: FillStyle(eoFill: shape.evenOdd)).widgetAccentable()
    default:
      path.fill(Color.primary, style: FillStyle(eoFill: shape.evenOdd)).widgetAccentable(shape.eyes)
    }
  }
}

/// A bot's face with its status: a dot while it waits on you, a ring while it works.
struct DozoBotFace: View {
  let bot: DozoBot
  let status: DozoStatus
  let size: CGFloat
  var asleep = false
  @Environment(\.widgetRenderingMode) private var mode

  var body: some View {
    DozoFace(
      character: bot.character, accent: Color(dozoHexString: bot.accent), size: size, asleep: asleep
    )
    .overlay(alignment: .bottomTrailing) {
      if status != .idle { mark.offset(x: 1) }
    }
  }

  private var mark: some View {
    let side = min(12, max(8, size * 0.26))
    return ZStack {
      if status == .waiting {
        Circle().fill(Color.dozoWaitingMark)
      } else {
        Circle().strokeBorder(Color.dozoWorkingMark, lineWidth: 2)
      }
    }
    .frame(width: side, height: side)
    // Cut out of the face by the surface's colour; a tinted or Lock Screen surface has none.
    .background {
      if mode == .fullColor { Circle().fill(Color.dozoWidgetBackground).padding(-2) }
    }
    .widgetAccentable()
  }
}

/// Faces side by side, each a little over the one before.
struct DozoFaceStack: View {
  let bots: [DozoBot]
  let status: DozoStatus
  let size: CGFloat
  var limit = 3

  var body: some View {
    HStack(spacing: -size * 0.18) {
      ForEach(Array(bots.prefix(limit)), id: \.self) { bot in
        DozoBotFace(bot: bot, status: status, size: size)
      }
    }
  }
}

/// The approval seal not yet stamped: dashed ink, never red. Red stands only for an approval given.
struct DozoSeal: View {
  var size: CGFloat = 26

  var body: some View {
    VStack(spacing: 0) {
      Text(verbatim: "承")
      Text(verbatim: "認")
    }
    .font(.system(size: size * 0.36, weight: .bold))
    .frame(width: size, height: size)
    .overlay {
      RoundedRectangle(cornerRadius: size * 0.23, style: .continuous)
        .strokeBorder(
          style: StrokeStyle(lineWidth: max(1.2, size * 0.062), dash: [size * 0.12, size * 0.08]))
    }
    .foregroundStyle(Color.primary)
    .rotationEffect(.degrees(-8))
    .widgetAccentable()
    .accessibilityHidden(true)
  }
}

/// The dragon asleep on its coil: what the widget shows when no bot waits or works.
struct DozoDragon: View {
  let width: CGFloat
  /// Tinted and Lock Screen surfaces paint everything one colour: the visor turns to a faint
  /// fill with an outline so the eyes, which take the tint, still read.
  @Environment(\.widgetRenderingMode) private var mode

  var body: some View {
    let box = DozoArt.dragonSize
    let k = width / box.width
    ZStack {
      ForEach(Array(DozoArt.dragon.enumerated()), id: \.offset) { _, shape in
        layer(shape, box: box, k: k)
      }
    }
    .frame(width: width, height: box.height * k)
    .accessibilityHidden(true)
  }

  @ViewBuilder
  private func layer(_ shape: DozoArtShape, box: CGSize, k: CGFloat) -> some View {
    let path = DozoArtPath(d: shape.d, canvas: box)
    let line = StrokeStyle(lineWidth: shape.width * k, lineCap: .round, lineJoin: .round)
    switch shape.paint {
    case .redLine:
      path.stroke(Color.dozoRed, style: line).opacity(shape.opacity).widgetAccentable()
    case .red:
      path.fill(Color.dozoRed, style: FillStyle(eoFill: shape.evenOdd)).widgetAccentable()
    case .band where mode != .fullColor:
      path.fill(Color.primary.opacity(0.18), style: FillStyle(eoFill: shape.evenOdd))
      path.stroke(Color.primary.opacity(0.6), style: StrokeStyle(lineWidth: 1.2 * k, lineJoin: .round))
    case .band:
      path.fill(Color.dozoBand)
    case .lid where mode != .fullColor:
      path.stroke(Color.primary, style: line).widgetAccentable()
    case .lid:
      path.stroke(Color.dozoLid, style: line)
    default:
      EmptyView()
    }
  }
}

/// A time on a row: the hour today, the weekday before. Never a running count.
struct DozoTime: View {
  let date: Date

  var body: some View {
    Group {
      if Calendar.current.isDateInToday(date) {
        Text(date, format: .dateTime.hour().minute())
      } else {
        Text(date, format: .dateTime.weekday(.abbreviated))
      }
    }
    .font(.system(size: 12.5))
    .monospacedDigit()
    .foregroundStyle(.tertiary)
  }
}

/// The count of bots waiting on you, the widget's largest text.
struct DozoCount: View {
  let value: Int
  var size: CGFloat = 38

  var body: some View {
    Text(value, format: .number)
      .font(.system(size: size, weight: .bold))
      .monospacedDigit()
      .widgetAccentable()
  }
}

/// Opens a bot's chat: the same link the bots-at-work Live Activity builds.
func dozoChatLink(_ bot: DozoBot?) -> URL? {
  guard let bot else { return nil }
  return WorkActivityAttributes.ContentState.Row(
    status: .waiting, title: bot.name, line: "", spaceId: bot.spaceId, botId: bot.botId,
    groupId: nil
  ).link
}

func dozoNames(_ bots: [DozoBot]) -> String {
  bots.map(\.name).joined(separator: ", ")
}

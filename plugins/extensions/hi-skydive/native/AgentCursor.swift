import AppKit

// A visual annotation on the selected window. The panel is never an input
// target and never controls, hides or samples the system pointer.
private final class CursorPanel: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

private final class CursorArt: NSView {
  override var isFlipped: Bool { true }
  let tip = CGPoint(x: 119, y: 54)
  var left = false
  var above = false
  var anchored = true
  var kind = "click"
  var direction = ""
  var phase = 1.0
  private let ink = NSColor(srgbRed: 0.27, green: 0.23, blue: 0.79, alpha: 1)
  private let sky = NSColor(srgbRed: 0.24, green: 0.66, blue: 1, alpha: 1)

  override func draw(_ dirtyRect: NSRect) {
    NSColor.clear.setFill()
    bounds.fill(using: .copy)
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    let transform = NSAffineTransform()
    transform.translateX(by: tip.x, yBy: tip.y)
    transform.concat()
    if anchored && phase < 1 {
      let r = 4 + 16 * phase
      let ring = NSBezierPath(ovalIn: NSRect(x: -r, y: -r, width: r * 2, height: r * 2))
      sky.withAlphaComponent(0.21 * (1 - phase)).setFill()
      ring.fill()
      ink.withAlphaComponent(0.82 * (1 - phase)).setStroke()
      ring.lineWidth = 2.0
      ring.stroke()
    }

    let shadow = NSShadow()
    shadow.shadowOffset = NSSize(width: 0, height: -1.5)
    shadow.shadowBlurRadius = 3.5
    shadow.shadowColor = NSColor(srgbRed: 0.06, green: 0.06, blue: 0.24, alpha: 0.42)
    if anchored {
      NSGraphicsContext.saveGraphicsState()
      let press = NSAffineTransform()
      press.scale(by: 1 - 0.13 * sin(.pi * min(1, phase * 2)))
      press.concat()
      // A folded arrow with a high-contrast edge on light and dark backgrounds.
      let arrow = NSBezierPath()
      arrow.move(to: .zero)
      arrow.line(to: CGPoint(x: 20, y: 13.5))
      arrow.curve(to: CGPoint(x: 19.4, y: 15.6), controlPoint1: CGPoint(x: 21.2, y: 14.4), controlPoint2: CGPoint(x: 20.9, y: 15.5))
      arrow.line(to: CGPoint(x: 11.3, y: 16.3))
      arrow.line(to: CGPoint(x: 6.8, y: 23))
      arrow.curve(to: CGPoint(x: 4.7, y: 22.6), controlPoint1: CGPoint(x: 6, y: 24.2), controlPoint2: CGPoint(x: 5, y: 24))
      arrow.close()
      arrow.lineJoinStyle = .round
      arrow.lineWidth = 3.6
      NSGraphicsContext.saveGraphicsState()
      shadow.set()
      NSColor.white.setStroke()
      arrow.stroke()
      NSGraphicsContext.restoreGraphicsState()
      NSGradient(starting: sky, ending: ink)?.draw(in: arrow, angle: 66)
      let fold = NSBezierPath()
      fold.move(to: .zero)
      fold.line(to: CGPoint(x: 11.3, y: 16.3))
      fold.line(to: CGPoint(x: 5.9, y: 23))
      fold.close()
      ink.withAlphaComponent(0.54).setFill()
      fold.fill()
      NSGraphicsContext.restoreGraphicsState()
    }

    let icon: String?
    switch kind {
    case "typing": icon = "keyboard"
    case "scroll": icon = "arrow." + direction
    case "drag": icon = "arrow.up.left.and.arrow.down.right"
    default: icon = nil
    }
    let name = NSAttributedString(string: "Hi-Skydive", attributes: [
      .font: NSFont.systemFont(ofSize: 11, weight: .semibold), .foregroundColor: NSColor.white
    ])
    let width = ceil(name.size().width) + (icon == nil ? 18 : 36)
    let x = anchored ? (left ? -width - 7 : 17) : -width
    let y: CGFloat = anchored ? (above ? -29 : 19) : 0
    let box = NSRect(x: x, y: y, width: width, height: 21)
    let badge = NSBezierPath(roundedRect: box, xRadius: 10.5, yRadius: 10.5)
    NSGraphicsContext.saveGraphicsState()
    shadow.set()
    ink.setFill()
    badge.fill()
    NSGraphicsContext.restoreGraphicsState()
    NSColor.white.withAlphaComponent(0.48).setStroke()
    badge.lineWidth = 0.75
    badge.stroke()
    if let icon, let image = NSImage(systemSymbolName: icon, accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(paletteColors: [.white])) {
      let size = image.size
      let scale = min(14 / size.width, 12 / size.height)
      image.draw(in: NSRect(x: x + 15 - size.width * scale / 2, y: box.midY - size.height * scale / 2,
                            width: size.width * scale, height: size.height * scale))
    }
    name.draw(at: NSPoint(x: box.maxX - name.size().width - 9, y: box.midY - name.size().height / 2))
  }
}

final class AgentCursor {
  private let art = CursorArt(frame: NSRect(x: 0, y: 0, width: 252, height: 110))
  private lazy var panel: CursorPanel = {
    let panel = CursorPanel(contentRect: art.bounds, styleMask: [.borderless, .nonactivatingPanel],
                            backing: .buffered, defer: false)
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    panel.ignoresMouseEvents = true
    panel.hidesOnDeactivate = false
    panel.animationBehavior = .none
    panel.isExcludedFromWindowsMenu = true
    panel.sharingType = .none
    panel.level = .normal
    panel.collectionBehavior = [.canJoinAllApplications, .transient, .ignoresCycle]
    panel.contentView = art
    panel.setAccessibilityElement(false)
    return panel
  }()
  private var timer: Timer?
  private var last: CGPoint?
  private var lastFrame: CGRect?

  func hide() {
    guard timer != nil else { return }
    timer?.invalidate()
    timer = nil
    panel.orderOut(nil)
    last = nil
    lastFrame = nil
  }

  private func bounds(_ pid: Int32, _ window: Int) -> CGRect? {
    guard let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(window)) as? [[String: Any]],
      let row = rows.first(where: { $0[kCGWindowNumber as String] as? Int == window }),
      row[kCGWindowOwnerPID as String] as? Int32 == pid,
      row[kCGWindowIsOnscreen as String] as? Bool == true,
      let dict = row[kCGWindowBounds as String] as? NSDictionary,
      let rect = CGRect(dictionaryRepresentation: dict), rect.width > 110, rect.height > 52 else { return nil }
    return rect
  }

  func show(_ mark: [String: Any], pid: Int32, window: Int) {
    guard let kind = mark["kind"] as? String, ["click", "drag", "scroll", "typing"].contains(kind),
      let frame = bounds(pid, window) else { hide(); return }
    func local(_ key: String) -> CGFloat? {
      guard let n = mark[key] as? Double, n >= 0, n < 1 else { return nil }
      return CGFloat(n)
    }
    var point: CGPoint?
    if let u = local("u"), let v = local("v") {
      point = CGPoint(x: frame.minX + u * frame.width, y: frame.minY + v * frame.height)
    } else if let x = mark["screenX"] as? Double, let y = mark["screenY"] as? Double {
      let p = CGPoint(x: x, y: y)
      if frame.contains(p) { point = p }
    }
    // Without a known control centre, show activity in the window corner.
    // Never invent a click point from the title, keyboard input or focus.
    let start = point ?? CGPoint(x: frame.maxX - 10, y: frame.minY + 9)
    var end = start
    var drag = 0.0
    if kind == "drag" {
      guard point != nil, let u = local("toU"), let v = local("toV"),
        let ms = mark["durationMs"] as? Int, (0...10000).contains(ms) else { return }
      end = CGPoint(x: frame.minX + u * frame.width, y: frame.minY + v * frame.height)
      drag = max(0.08, Double(ms) / 1000)
    }
    let reduced = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    let from = point != nil && lastFrame == frame ? last ?? start : start
    let glide = from != start && drag == 0 && !reduced ? 0.16 : 0.0
    if reduced { drag = 0 }
    art.kind = kind
    art.anchored = point != nil
    art.direction = mark["direction"] as? String ?? ""
    lastFrame = frame
    let began = ProcessInfo.processInfo.systemUptime
    let height = CGDisplayBounds(CGMainDisplayID()).height
    let finish = glide + drag + 1.2
    var nextCheck = 0.15
    timer?.invalidate()
    func draw(_ cursor: AgentCursor, _ t: Double) {
      if t >= finish { cursor.hide(); return }
      if t >= nextCheck {
        if cursor.bounds(pid, window) != frame { cursor.hide(); return }
        nextCheck = t + 0.15
      }
      let fraction = glide > 0 ? 1 - pow(1 - min(1, t / glide), 3) : drag > 0 ? min(1, t / drag) : 1
      let a = glide > 0 ? from : start
      let p = CGPoint(x: a.x + (end.x - a.x) * fraction, y: a.y + (end.y - a.y) * fraction)
      cursor.last = point == nil ? nil : p
      let view = cursor.art
      view.left = frame.maxX - p.x < 122
      view.above = frame.maxY - p.y < 50
      view.phase = reduced ? 1 : min(1, max(0, (t - glide) / 0.4))
      let panel = cursor.panel
      let origin = CGPoint(x: floor(p.x - view.tip.x), y: floor(height - p.y - view.bounds.height + view.tip.y))
      if panel.frame.origin != origin { panel.setFrameOrigin(origin) }
      let opacity = reduced ? 1 : min(1, (finish - t) / 0.25)
      if panel.alphaValue != opacity { panel.alphaValue = opacity }
      if t == 0 || t <= glide + 0.44 || t <= drag + 0.02 { view.needsDisplay = true }
    }
    timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 60, repeats: true) { [weak self] _ in
      guard let self else { return }
      draw(self, ProcessInfo.processInfo.systemUptime - began)
    }
    draw(self, 0)
    // Insert directly above this window, below any windows covering it.
    panel.order(.above, relativeTo: window)
  }
}

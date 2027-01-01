import AppKit

// A visual annotation on the selected window. The panel is never an input
// target and never controls, hides or samples the system pointer.
private final class CursorPanel: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }

  // Let transparent padding extend beyond the screen. AppKit's default
  // menu bar constraint would shift the pointer tip away from the action.
  override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
    frameRect
  }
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
  private let spinner = CAShapeLayer()

  // The compositor animates just the small arc. No drawing timer or window
  // queries are needed to keep a stationary pointer spinning.
  func setSymbol(_ value: String) {
    kind = value
    if value != "loading" {
      spinner.removeAnimation(forKey: "spin")
      spinner.removeFromSuperlayer()
    }
    needsDisplay = true
  }

  private func drawSpinner(at center: CGPoint) {
    if spinner.superlayer == nil {
      spinner.bounds = CGRect(x: 0, y: 0, width: 12, height: 12)
      spinner.path = CGPath(ellipseIn: spinner.bounds.insetBy(dx: 1, dy: 1), transform: nil)
      spinner.strokeColor = NSColor.white.cgColor
      spinner.fillColor = nil
      spinner.lineWidth = 1.8
      spinner.lineCap = .round
      spinner.strokeEnd = 0.72
      layer?.addSublayer(spinner)
    }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    spinner.position = center
    CATransaction.commit()
    if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
      spinner.removeAnimation(forKey: "spin")
    } else if spinner.animation(forKey: "spin") == nil {
      let spin = CABasicAnimation(keyPath: "transform.rotation")
      spin.byValue = 2 * Double.pi
      spin.duration = 0.9
      spin.repeatCount = .infinity
      spinner.add(spin, forKey: "spin")
    }
  }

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
    case "paused": icon = "pause.fill"
    case "typing": icon = "keyboard"
    case "scroll": icon = "arrow." + direction
    case "drag": icon = "arrow.up.left.and.arrow.down.right"
    default: icon = nil
    }
    let name = NSAttributedString(string: "Hi-Skydive", attributes: [
      .font: NSFont.systemFont(ofSize: 11, weight: .semibold), .foregroundColor: NSColor.white
    ])
    let width = ceil(name.size().width) + (icon == nil && kind != "loading" ? 18 : 36)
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
    if kind == "loading" {
      drawSpinner(at: CGPoint(x: tip.x + x + 15, y: tip.y + box.midY))
    } else if let icon, let image = NSImage(systemSymbolName: icon, accessibilityDescription: nil)?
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
    art.wantsLayer = true
    panel.contentView = art
    panel.setAccessibilityElement(false)
    return panel
  }()
  enum Activity: String { case idle, loading, paused }
  private var activity: Activity = .idle
  private var target: CursorTarget?
  private var motion: Timer?
  private var frame: CGRect?
  private var last: CGPoint?
  private var displayHeight: CGFloat = 0
  private var reduced = false

  func bind(pid: Int32, window: Int, activity: Activity) {
    hide()
    guard pid > 0, window > 0 else { return }
    self.activity = activity
    target = CursorTarget(pid: pid, window: window) { [weak self] in self?.refresh(reorder: $0) }
    refresh()
  }

  func setActivity(_ value: Activity, reset: Bool = false) {
    activity = value
    if reset { last = nil }
    if reset || value == .paused { stopMotion() }
    refresh()
    if motion == nil { rest() }
  }

  func resume(pid: Int32, window: Int, reset: Bool) {
    if target == nil { bind(pid: pid, window: window, activity: .loading) }
    else { setActivity(.loading, reset: reset) }
  }

  private func stopMotion() {
    motion?.invalidate()
    motion = nil
  }

  // Losing visibility temporarily must not orphan the monitor. A new
  // binding, in contrast, never inherits a point from the previous window.
  private func detach() {
    target = nil
    stopMotion()
    frame = nil
    last = nil
  }

  func hide() {
    guard target != nil else { return }
    detach()
    art.setSymbol("idle")
    panel.orderOut(nil)
  }

  func finish(_ done: @escaping () -> Void) {
    guard target != nil, panel.isVisible, !reduced else {
      hide()
      done()
      return
    }
    detach()
    NSAnimationContext.runAnimationGroup { context in
      context.duration = 0.15
      panel.animator().alphaValue = 0
    } completionHandler: { [self] in
      if target == nil {
        art.setSymbol("idle")
        panel.orderOut(nil)
      }
      done()
    }
  }

  private func refresh(reorder: Bool = false) {
    guard let target else { return }
    let next = target.bounds()
    let height = CGDisplayBounds(CGMainDisplayID()).height
    let reduce = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    guard next != frame || height != displayHeight || reduced != reduce else {
      if reorder && next != nil { panel.order(.above, relativeTo: target.window) }
      return
    }
    stopMotion()
    if let old = frame, let next, old.size == next.size, let point = last {
      last = CGPoint(x: point.x + next.minX - old.minX, y: point.y + next.minY - old.minY)
    } else {
      // Resizing can reflow controls. Wait for a verified action to anchor again.
      last = nil
    }
    frame = next
    displayHeight = height
    reduced = reduce
    guard next != nil else {
      art.setSymbol("idle")
      panel.orderOut(nil)
      return
    }
    rest()
    panel.alphaValue = 1
    panel.order(.above, relativeTo: target.window)
  }

  private func rest() {
    guard let frame else { return }
    art.setSymbol(activity.rawValue)
    position(last, in: frame, phase: 1)
  }

  private func position(_ point: CGPoint?, in frame: CGRect, phase: Double) {
    // An unknown location gets a corner badge, never an invented hit point.
    let p = point ?? CGPoint(x: frame.maxX - 10, y: frame.minY + 9)
    art.anchored = point != nil
    art.left = frame.maxX - p.x < 122
    art.above = frame.maxY - p.y < 50
    art.phase = phase
    let origin = CGPoint(x: floor(p.x - art.tip.x),
                         y: floor(displayHeight - p.y - art.bounds.height + art.tip.y))
    if panel.frame.origin != origin { panel.setFrameOrigin(origin) }
    art.needsDisplay = true
  }

  func show(_ mark: [String: Any], pid: Int32, window: Int) {
    guard let kind = mark["kind"] as? String, ["click", "drag", "scroll", "typing"].contains(kind)
    else { return }
    if target == nil { bind(pid: pid, window: window, activity: .idle) }
    guard target?.pid == pid, target?.window == window else { return }
    refresh()
    guard let frame else { return }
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
    var end = point
    var drag = 0.0
    if kind == "drag" {
      guard point != nil, let u = local("toU"), let v = local("toV"),
        let ms = mark["durationMs"] as? Int, (0...10000).contains(ms) else { return }
      end = CGPoint(x: frame.minX + u * frame.width, y: frame.minY + v * frame.height)
      if !reduced { drag = max(0.08, Double(ms) / 1000) }
    }
    stopMotion()
    let start = drag > 0 ? point : last ?? point
    // The next step of a batch can arrive before this animation ends.
    // Keep the verified destination instead of an intermediate frame.
    if let end { last = end }
    let glide = !reduced && drag == 0 && start != end && start != nil && end != nil ? 0.16 : 0
    let duration = max(glide + 0.4, drag)
    let began = ProcessInfo.processInfo.systemUptime
    art.setSymbol(kind)
    art.direction = mark["direction"] as? String ?? ""
    func draw(_ cursor: AgentCursor, _ t: Double) {
      var p = end
      if let a = start, let b = end, glide + drag > 0 {
        let fraction = glide > 0 ? 1 - pow(1 - min(1, t / glide), 3) : min(1, t / drag)
        p = CGPoint(x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction)
      }
      cursor.position(p, in: frame, phase: cursor.reduced ? 1 : min(1, max(0, (t - glide) / 0.4)))
    }
    draw(self, 0)
    motion = Timer.scheduledTimer(withTimeInterval: reduced ? duration : 1.0 / 60, repeats: true) {
      [weak self] timer in
      guard let self else { timer.invalidate(); return }
      let t = ProcessInfo.processInfo.systemUptime - began
      draw(self, t)
      if t >= duration {
        self.stopMotion()
        self.rest()
      }
    }
  }
}

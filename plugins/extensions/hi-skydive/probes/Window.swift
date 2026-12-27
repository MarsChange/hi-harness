// A disposable non-frontmost target for the on-device action probe.
import AppKit

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let bar = NSMenu(title: "Main")
bar.addItem(NSMenuItem(title: "Probe", action: nil, keyEquivalent: ""))
let edit = NSMenuItem(title: "Edit", action: nil, keyEquivalent: "")
bar.addItem(edit)
let menu = NSMenu(title: "Edit")
menu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
edit.submenu = menu
app.mainMenu = bar
let window = NSWindow(contentRect: NSRect(x: 48, y: 58, width: 360, height: 400),
                      styleMask: [.titled], backing: .buffered, defer: false)
window.title = CommandLine.arguments[1]
let field = NSTextField(string: "Seed")
field.frame = NSRect(x: 16, y: 320, width: 304, height: 28)
field.setAccessibilityLabel("AuditField")
let editor = NSTextView(frame: NSRect(x: 16, y: 213, width: 304, height: 62))
editor.isRichText = false
editor.setAccessibilityLabel("Notes")
let label = NSTextField(labelWithString: "Unchanged")
label.frame = NSRect(x: 16, y: 355, width: 300, height: 25)
final class Handler: NSObject {
  // These menu commands operate only on the fixture label and a private board.
  let board = NSPasteboard.withUniqueName()
  @objc func clicked(_ sender: Any) { label.stringValue = "Confirmed" }
  @objc func copyLabel(_ sender: Any) {
    board.clearContents()
    board.setString(label.stringValue, forType: .string)
    events.append("copy")
  }
  @objc func cutLabel(_ sender: Any) {
    board.clearContents()
    board.setString(label.stringValue, forType: .string)
    label.stringValue = ""
    events.append("cut")
  }
  @objc func pasteLabel(_ sender: Any) {
    label.stringValue = board.string(forType: .string) ?? ""
    events.append("paste")
  }
  @objc func findLabel(_ sender: Any) { events.append("find") }
  @objc func saveLabel(_ sender: Any) { events.append("save") }
  @objc func undoLabel(_ sender: Any) { events.append("undo") }
  @objc func redoLabel(_ sender: Any) { events.append("redo") }
}
let handler = Handler()
for (name, key, action) in [
  ("Copy", "c", #selector(Handler.copyLabel(_:))),
  ("Cut", "x", #selector(Handler.cutLabel(_:))),
  ("Paste", "v", #selector(Handler.pasteLabel(_:))),
  ("Find", "f", #selector(Handler.findLabel(_:))),
  ("Save", "s", #selector(Handler.saveLabel(_:))),
  ("Undo", "z", #selector(Handler.undoLabel(_:))),
  ("Redo", "z", #selector(Handler.redoLabel(_:)))
] {
  let item = menu.addItem(withTitle: name, action: action, keyEquivalent: key)
  item.target = handler
  if name == "Redo" { item.keyEquivalentModifierMask = [.command, .shift] }
}
let button = NSButton(title: "Check", target: handler, action: #selector(Handler.clicked(_:)))
button.frame = NSRect(x: 96, y: 280, width: 136, height: 32)
var events = [String]()
var scrollDeltas = [CGFloat]()
final class Pad: NSView {
  override var acceptsFirstResponder: Bool { true }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) {
    window?.makeFirstResponder(self)
    if event.modifierFlags.contains(.shift) { events.append("shift") }
    events.append("down_" + String(event.clickCount))
  }
  override func mouseUp(with event: NSEvent) { events.append("up") }
  override func mouseDragged(with event: NSEvent) {
    if events.last != "drag" { events.append("drag") }
  }
  override func rightMouseDown(with event: NSEvent) { events.append("right") }
  override func otherMouseDown(with event: NSEvent) { events.append("middle") }
  override func rightMouseDragged(with event: NSEvent) {
    if events.last != "right_drag" { events.append("right_drag") }
  }
  override func rightMouseUp(with event: NSEvent) { events.append("right_up") }
  override func otherMouseDragged(with event: NSEvent) {
    if events.last != "middle_drag" { events.append("middle_drag") }
  }
  override func otherMouseUp(with event: NSEvent) { events.append("middle_up") }
  override func scrollWheel(with event: NSEvent) {
    if event.scrollingDeltaY != 0 { scrollDeltas.append(abs(event.scrollingDeltaY)) }
    if event.scrollingDeltaX != 0 { events.append("scrollX") }
    if event.scrollingDeltaY != 0 { events.append("scrollY") }
  }
}
let pad = Pad(frame: NSRect(x: 0, y: 0, width: 360, height: 195))
for item in [button, field, editor, label, pad] as [NSView] { window.contentView!.addSubview(item) }
let monitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown]) { event in
  if event.keyCode == 121 { events.append("pageDown") }
  if event.keyCode == 36 { events.append("Enter") }
  return event
}
window.orderFrontRegardless()
window.makeFirstResponder(pad)
DispatchQueue.global().async {
  while readLine() != nil {}
  DispatchQueue.main.async {
    handler.board.releaseGlobally()
    exit(0)
  }
}
var before = Data()
Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
  var state: [String: Any] = ["pid": Int(getpid()), "window": window.windowNumber,
    "label": label.stringValue, "field": field.stringValue, "notes": editor.string,
    "selected": field.currentEditor()?.selectedRange.length ?? -1, "events": events, "scrollDeltas": scrollDeltas]
  if CommandLine.arguments.contains("--pointer") {
    let point = window.convertPoint(fromScreen: NSEvent.mouseLocation)
    state["insidePad"] = pad.frame.contains(point)
    let from = window.convertPoint(toScreen: CGPoint(x: 100, y: 90))
    let to = window.convertPoint(toScreen: CGPoint(x: 230, y: 90))
    if [from, to].allSatisfy({ NSWindow.windowNumber(at: $0, belowWindowWithWindowNumber: 0) == window.windowNumber }) {
      state["pad"] = ["x": Int(from.x), "toX": Int(to.x),
                      "y": Int(CGDisplayBounds(CGMainDisplayID()).height - from.y)]
    }
  }
  let data = try! JSONSerialization.data(withJSONObject: state, options: .sortedKeys)
  if data != before {
    before = data
    FileHandle.standardOutput.write(data + Data([10]))
  }
}
DispatchQueue.main.asyncAfter(deadline: .now() + (CommandLine.arguments.contains("--pointer") ? 420 : 90)) { exit(0) }
app.run()

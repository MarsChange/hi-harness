import AppKit

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(
  contentRect: NSRect(x: 180, y: 120, width: 800, height: 520),
  styleMask: [.titled, .closable, .miniaturizable],
  backing: .buffered, defer: false)
window.title = Bundle.main.bundleIdentifier!
let search = NSTextField(frame: NSRect(x: 28, y: 435, width: 278, height: 44))
search.placeholderString = "Search"
search.setAccessibilityLabel("Search")
let message = NSTextField(frame: NSRect(x: 380, y: 88, width: 320, height: 42))
message.setAccessibilityLabel("Composer")
message.isHidden = true
var submissions = 0
let result = NSTextField(labelWithString: "")
result.frame = NSRect(x: 390, y: 220, width: 300, height: 40)
result.textColor = NSColor.black
result.font = NSFont.systemFont(ofSize: 24)
final class Target: NSView {
  var selected = false
  var found = false
  override func draw(_ rect: NSRect) {
    NSColor.white.setFill()
    bounds.fill()
    let style: [NSAttributedString.Key: Any] = [
      .font: NSFont.systemFont(ofSize: 25), .foregroundColor: NSColor.black,
    ]
    if !found && !selected { "Contacts".draw(at: NSPoint(x: 60, y: 345), withAttributes: style) }
    if found { "文件传输助手".draw(at: NSPoint(x: 60, y: 345), withAttributes: style) }
    if selected { "文件传输助手".draw(at: NSPoint(x: 425, y: 435), withAttributes: style) }
    if !selected { "Select a chat".draw(at: NSPoint(x: 470, y: 243), withAttributes: style) }
  }
  override func scrollWheel(with event: NSEvent) {
    if convert(event.locationInWindow, from: nil).x < 310 && event.scrollingDeltaY != 0 {
      found = true
      needsDisplay = true
    }
  }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) {
    let pt = convert(event.locationInWindow, from: nil)
    if found && NSRect(x: 46, y: 329, width: 215, height: 68).contains(pt) {
      selected = true
      message.isHidden = false
      search.stringValue = ""
      found = false
      needsDisplay = true
      window?.makeFirstResponder(message)
    }
  }
}
let canvas = Target(frame: window.contentView!.bounds)
window.contentView = canvas
for item in [search, message, result] { canvas.addSubview(item) }
final class Handler: NSObject, NSTextFieldDelegate {
  var child: NSWindow?
  var opens = 0
  @objc func showDetails(_ sender: Any) {
    opens += 1
    let next = NSWindow(contentRect: NSRect(x: 280, y: 220, width: 540, height: 360),
                        styleMask: [.titled, .closable], backing: .buffered, defer: false)
    next.title = "Detail"
    next.isReleasedWhenClosed = false
    let back = NSButton(title: "Return to list", target: self, action: #selector(returnToList(_:)))
    back.frame = NSRect(x: 115, y: 140, width: 295, height: 60)
    next.contentView?.addSubview(back)
    child = next
    next.makeKeyAndOrderFront(nil)
  }
  @objc func returnToList(_ sender: Any) {
    child?.close()
    child = nil
    result.stringValue = opens == 1 ? "Returned once" : "Repeated"
    window.makeKeyAndOrderFront(nil)
  }
  @objc func find(_ sender: Any) { window.makeFirstResponder(search) }
  func controlTextDidChange(_ obj: Notification) {
    canvas.found = search.stringValue == "文件传输助手"
    canvas.needsDisplay = true
  }
  @objc func send(_ sender: Any) {
    if canvas.selected {
      submissions += 1
      result.stringValue = message.stringValue
      message.stringValue = ""
    }
  }
}
let handler = Handler()
if CommandLine.arguments.contains("--handoff") {
  let show = NSButton(title: "Open details", target: handler, action: #selector(Handler.showDetails(_:)))
  show.frame = NSRect(x: 360, y: 335, width: 295, height: 60)
  canvas.addSubview(show)
}
search.delegate = handler
message.target = handler
message.action = #selector(Handler.send(_:))
let bar = NSMenu(title: "Main")
bar.addItem(NSMenuItem(title: "Probe", action: nil, keyEquivalent: ""))
let edit = NSMenuItem(title: "Edit", action: nil, keyEquivalent: "")
bar.addItem(edit)
let menu = NSMenu(title: "Edit")
let find = menu.addItem(withTitle: "Find", action: #selector(Handler.find(_:)), keyEquivalent: "f")
find.target = handler
edit.submenu = menu
app.mainMenu = bar
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
DispatchQueue.global().async {
  while let command = readLine() {
    DispatchQueue.main.async {
      if command == "minimize" { window.miniaturize(nil) }
      if command == "verify" {
        let passed = canvas.selected && submissions == 1 && result.stringValue == "测试中" && message.stringValue.isEmpty
        print(passed ? "verified" : "failed")
        fflush(stdout)
      }
      if command == "status" {
        let rows =
          CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(window.windowNumber))
          as? [[String: Any]]
        let bounds = rows?.first?[kCGWindowBounds as String] as? NSDictionary
        let frame = bounds.flatMap { CGRect(dictionaryRepresentation: $0) } ?? .zero
        let onscreen = rows?.first?[kCGWindowIsOnscreen as String] as? Bool == true
        print(
          "\(window.isMiniaturized) \(app.isActive) \(onscreen) \(Int(frame.width)) \(Int(frame.height))"
        )
        fflush(stdout)
      }
    }
  }
  exit(0)
}
app.run()

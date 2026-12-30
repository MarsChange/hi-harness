import AppKit

// Own the only window the visual probe can select. Its text is not an AX label.
final class Canvas: NSView {
  var failed = false
  override func draw(_ rect: NSRect) {
    (failed ? NSColor.lightGray : NSColor.white).setFill()
    bounds.fill()
    let style: [NSAttributedString.Key: Any] = [
      .font: NSFont.systemFont(ofSize: 21),
      .foregroundColor: NSColor.black,
    ]
    (failed ? "Build failed" : "Build ready").draw(
      at: NSPoint(x: 50, y: 240), withAttributes: style)
    "构建状态".draw(at: NSPoint(x: 50, y: 48), withAttributes: style)
  }
}

@main
struct Probe {
  static func main() {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let window = NSWindow(
      contentRect: NSRect(x: 48, y: 48, width: 760, height: 360),
      styleMask: [.titled], backing: .buffered, defer: false)
    let view = Canvas(frame: window.contentView!.bounds)
    window.contentView = view
    window.title = "Hi-Skydive Canvas"
    window.orderFrontRegardless()
    DispatchQueue.global().async {
      while let line = readLine(),
        let req = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
      {
        DispatchQueue.main.sync {
          let method = req["method"] as? String
          var result: [String: Any] = ["pid": getpid(), "window": window.windowNumber]
          if method == "change" {
            view.failed = true
            view.display()
          } else if method == "ocr" || method == "grid" {
            result = WindowVision.analyze(req["params"] as! [String: Any], grid: method == "grid")
          }
          let reply: [String: Any] = ["id": req["id"]!, "result": result]
          FileHandle.standardOutput.write(
            try! JSONSerialization.data(withJSONObject: reply) + Data([10]))
        }
      }
      exit(0)
    }
    app.run()
  }
}

import AppKit
import Carbon
import ScreenCaptureKit

// Linked into the responsible driver. One request per process, no stored pixels.
private typealias Fields = [String: Any]

private func available() -> Bool {
  guard !IsSecureEventInputEnabled(),
    let session = CGSessionCopyCurrentDictionary() as? Fields
  else { return false }
  return session["CGSSessionScreenIsLocked"] as? Bool != true
    && session["kCGSSessionOnConsoleKey"] as? Bool != false
}

private func attribute<T>(_ element: AXUIElement, _ key: String) -> T? {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else {
    return nil
  }
  return value as? T
}

// Use cua-driver's AX ↔ CG binding. A title or position is never a window identifier.
private typealias WindowID = @convention(c) (AXUIElement) -> CGWindowID

private func windows(_ args: Fields, _ windowID: WindowID, restore: Bool) -> Fields {
  guard let pid = args["pid"] as? Int32, pid > 0,
    let app = NSRunningApplication(processIdentifier: pid), app.activationPolicy == .regular,
    let bundle = args["bundle"] as? String, app.bundleIdentifier == bundle, !protected(bundle),
    !app.isTerminated, AXIsProcessTrusted()
  else { return ["error": "target_lost"] }
  let owner = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(owner, 0.6)
  let focused: AXUIElement? = attribute(owner, kAXFocusedWindowAttribute)
  let main: AXUIElement? = attribute(owner, kAXMainWindowAttribute)
  let all: [AXUIElement] = attribute(owner, kAXWindowsAttribute) ?? []
  guard all.count <= 64 else { return ["error": "ambiguous_target"] }
  let focusID = focused.map(windowID)
  let mainID = main.map(windowID)
  var seen = Set<CGWindowID>()
  var rows = [Fields]()
  var target: AXUIElement?
  let requested = args["window"] as? CGWindowID
  for win in [focused, main].compactMap({ $0 }) + all {
    let id = windowID(win)
    var process: pid_t = 0
    guard id != 0, seen.insert(id).inserted,
      AXUIElementGetPid(win, &process) == .success, process == pid
    else { continue }
    let role: String? = attribute(win, kAXSubroleAttribute)
    let standard = role == nil || role == kAXStandardWindowSubrole
    let modal = attribute(win, kAXModalAttribute) as Bool? == true
    if modal || (id == focusID && role == kAXDialogSubrole) {
      return ["error": "window_not_ready"]
    }
    if restore {
      if id == requested && standard { target = win }
      continue
    }
    let title: String = attribute(win, kAXTitleAttribute) ?? ""
    var row: Fields = [
      "window": id, "title": String(title.prefix(240)), "standard": standard,
      "focused": id == focusID, "main": id == mainID,
      "minimized": attribute(win, kAXMinimizedAttribute) as Bool? == true,
    ]
    var size = CGSize.zero
    if let value: CFTypeRef = attribute(win, kAXSizeAttribute),
      CFGetTypeID(value) == AXValueGetTypeID(),
      AXValueGetValue(value as! AXValue, .cgSize, &size), size.width > 0, size.height > 0
    {
      row["width"] = size.width
      row["height"] = size.height
    }
    rows.append(row)
  }
  if !restore {
    return ["pid": pid, "bundle": bundle, "windows": rows]
  }
  guard let target, let requested, windowID(target) == requested else {
    return ["error": "target_lost"]
  }
  guard available(), !app.isTerminated else { return ["error": "target_lost"] }
  if attribute(target, kAXMinimizedAttribute) as Bool? == true {
    // Deminiaturization is asynchronous. The caller rechecks AX and CG
    // together before authorizing a view.
    guard
      AXUIElementSetAttributeValue(target, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
        == .success
    else { return ["error": "window_not_ready"] }
  }
  if app.isHidden { app.unhide() }
  app.activate(options: [])
  let raised = AXUIElementPerformAction(target, kAXRaiseAction as CFString)
  guard raised == .success || raised == .actionUnsupported else {
    return ["error": "window_not_ready"]
  }
  return ["pid": pid, "window": requested]
}

private func display(_ args: Fields) async throws -> Fields {
  guard CGPreflightScreenCaptureAccess() else { return ["error": "setup_required"] }
  let content = try await SCShareableContent.excludingDesktopWindows(
    false, onScreenWindowsOnly: true)
  let front = NSWorkspace.shared.frontmostApplication
  guard available(), !protected(front?.bundleIdentifier) else { return ["error": "protected_app"] }
  let main = CGMainDisplayID()
  let displays = content.displays
  let preferred = content.windows.first {
    $0.windowLayer == 0 && $0.owningApplication?.processID == front?.processIdentifier
      && $0.frame.width > 0 && $0.frame.height > 0
  }?.frame
  let id: CGDirectDisplayID
  if let requested = args["displayId"] as? UInt32 {
    id = requested
  } else if let rect = preferred,
    let best = displays.max(by: {
      let a = $0.frame.intersection(rect)
      let b = $1.frame.intersection(rect)
      return a.width * a.height < b.width * b.height
    }), best.frame.intersects(rect)
  {
    id = best.displayID
  } else {
    id = main
  }
  guard let screen = displays.first(where: { $0.displayID == id }), CGDisplayIsAsleep(id) == 0
  else { return ["error": "display_unavailable"] }
  let bounds = CGDisplayBounds(id)
  let excluded = content.applications.filter { protected($0.bundleIdentifier) }
  let filter = SCContentFilter(
    display: screen, excludingApplications: excluded, exceptingWindows: [])
  let scale = min(2.0, 1600.0 / max(bounds.width, bounds.height))
  let config = SCStreamConfiguration()
  config.width = max(1, Int((scale * bounds.width).rounded()))
  config.height = max(1, Int((scale * bounds.height).rounded()))
  config.showsCursor = false
  let image = try await SCScreenshotManager.captureImage(
    contentFilter: filter, configuration: config)
  guard
    let data = NSBitmapImageRep(cgImage: image).representation(
      using: .jpeg, properties: [.compressionFactor: 0.8]),
    data.count <= 3_145_680, available(), CGDisplayBounds(id) == bounds,
    NSWorkspace.shared.frontmostApplication?.processIdentifier == front?.processIdentifier
  else { return ["error": "stale_view"] }
  return [
    "displayId": id, "primary": id == main, "width": image.width, "height": image.height,
    "displayWidth": Int(bounds.width), "displayHeight": Int(bounds.height),
    "displays": displays.map {
      [
        "id": Int($0.displayID), "x": Int($0.frame.minX), "y": Int($0.frame.minY),
        "width": Int($0.frame.width), "height": Int($0.frame.height),
      ]
    },
    "image": "data:image/jpeg;base64," + data.base64EncodedString(),
  ]
}

@_cdecl("hi_surface")
public func surface(_ windowID: @escaping @convention(c) (AXUIElement) -> CGWindowID) {
  guard let line = readLine(), line.utf8.count < 4096,
    let request = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? Fields,
    let id = request["id"] as? Int, let args = request["params"] as? Fields
  else { exit(64) }
  Task { @MainActor in
    var result: Fields = ["error": "denied"]
    if available() {
      switch request["method"] as? String {
      case "windows": result = windows(args, windowID, restore: false)
      case "restore": result = windows(args, windowID, restore: true)
      case "display": result = (try? await display(args)) ?? ["error": "display_unavailable"]
      default: break
      }
    }
    if let data = try? JSONSerialization.data(withJSONObject: ["id": id, "result": result]) {
      FileHandle.standardOutput.write(data + Data([10]))
    }
    exit(0)
  }
  RunLoop.main.run()
}

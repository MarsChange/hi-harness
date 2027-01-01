import AppKit

// Observe one granted window. Events can invalidate its geometry, but can
// never select another window or authorize input.
final class CursorTarget {
  let pid: Int32
  let window: Int
  private let application: NSRunningApplication?
  private let changed: (_ reorder: Bool) -> Void
  private var observers = [(NotificationCenter, NSObjectProtocol)]()
  private var accessibility: AXObserver?
  private var fallback: Timer?
  private var hadFullSize = false

  init(pid: Int32, window: Int, changed: @escaping (Bool) -> Void) {
    self.pid = pid
    self.window = window
    application = NSRunningApplication(processIdentifier: pid)
    self.changed = changed
    let workspace = NSWorkspace.shared.notificationCenter
    for name in [NSWorkspace.activeSpaceDidChangeNotification,
                 NSWorkspace.didActivateApplicationNotification,
                 NSWorkspace.didHideApplicationNotification,
                 NSWorkspace.didUnhideApplicationNotification,
                 NSWorkspace.didTerminateApplicationNotification] {
      observe(workspace, name)
    }
    observe(.default, NSApplication.didChangeScreenParametersNotification)
    observe(workspace, NSWorkspace.accessibilityDisplayOptionsDidChangeNotification)
    observeGeometry()

    // The UI helper often lacks the driver's AX grant. Even AX-enabled
    // apps can omit move or restore notifications (e.g. Stage Manager).
    let timer = Timer(timeInterval: accessibility == nil ? 0.35 : 1, repeats: true) { [weak self] _ in
      self?.changed(false)
    }
    timer.tolerance = 0.05
    RunLoop.main.add(timer, forMode: .common)
    fallback = timer
  }

  private func observe(_ center: NotificationCenter, _ name: Notification.Name) {
    let token = center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
      // Activation and Space changes can alter z-order without moving the window.
      self?.changed(true)
    }
    observers.append((center, token))
  }

  private func observeGeometry() {
    // Never prompt for an additional permission for visual feedback.
    guard AXIsProcessTrusted() else { return }
    var observer: AXObserver?
    guard AXObserverCreate(pid, { _, _, _, context in
      guard let context else { return }
      Unmanaged<CursorTarget>.fromOpaque(context).takeUnretainedValue().changed(false)
    }, &observer) == .success, let observer else { return }
    let owner = AXUIElementCreateApplication(pid)
    let context = Unmanaged.passUnretained(self).toOpaque()
    for name in [kAXWindowMovedNotification, kAXWindowResizedNotification,
                 kAXWindowMiniaturizedNotification, kAXWindowDeminiaturizedNotification] {
      if AXObserverAddNotification(observer, owner, name as CFString, context) == .success {
        accessibility = observer
      }
    }
    if accessibility != nil {
      CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
    }
  }

  deinit {
    fallback?.invalidate()
    for (center, token) in observers { center.removeObserver(token) }
    if let accessibility {
      CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(accessibility), .commonModes)
    }
  }

  func bounds() -> CGRect? {
    guard application?.isTerminated != true, application?.isHidden != true,
      let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(window)) as? [[String: Any]],
      let row = rows.first(where: { $0[kCGWindowNumber as String] as? Int == window }),
      row[kCGWindowOwnerPID as String] as? Int32 == pid,
      row[kCGWindowIsOnscreen as String] as? Bool == true,
      let dict = row[kCGWindowBounds as String] as? NSDictionary,
      let rect = CGRect(dictionaryRepresentation: dict), rect.width > 110, rect.height > 52
    else { return nil }
    // Stage Manager can leave a reduced window marked on-screen. Do not
    // mistake a small panel that was selected at its own size for a thumbnail.
    if !isThumbnailSize(rect) { hadFullSize = true }
    else if hadFullSize && application?.isActive != true { return nil }
    return rect
  }
}

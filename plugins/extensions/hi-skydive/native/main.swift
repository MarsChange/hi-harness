import AppKit

// This process owns the local grant until the Runtime stops it or the session ends.
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
if CommandLine.arguments.dropFirst().first == "--confirm-permission" {
  guard CommandLine.arguments.count == 4,
    ["accessibility", "screen"].contains(CommandLine.arguments[2])
  else { exit(64) }
  let zh = CommandLine.arguments.last == "zh"
  let access = CommandLine.arguments[2] == "accessibility"
  let permission = access ? (zh ? "辅助功能" : "Accessibility") : (zh ? "屏幕与系统音频录制" : "Screen & System Audio Recording")
  let alert = NSAlert()
  alert.icon = NSImage(systemSymbolName: "lock.shield", accessibilityDescription: nil)
  alert.messageText = "Hi-Skydive · \(permission)"
  alert.informativeText = zh
    ? "继续后会向 macOS 请求「\(permission)」权限。请在系统设置中为 Hi-Skydive 开启此权限。共享窗口仍需单独确认。"
    : "Request \(permission) from macOS? Enable Hi-Skydive in System Settings. Sharing a window still requires separate approval."
  if access, #available(macOS 27.3, *) {
    alert.messageText = zh ? "Hi-Skydive · 系统与 App 保护覆盖" : "Hi-Skydive · System & App Protection Override"
    alert.informativeText = zh
      ? "Hi-Skydive 将向 macOS 请求「控制整台 Mac 和所有 App」。此系统权限可访问所有应用中的数据。请核对应用后决定是否允许。是否自动选窗由 Hi-Skydive 设置决定。"
      : "Hi-Skydive will ask macOS to control your entire Mac and all apps. This permission can access data across apps. Verify the app before deciding. Hi-Skydive settings control automatic window selection."
  }
  alert.addButton(withTitle: zh ? "取消" : "Cancel")
  alert.addButton(withTitle: zh ? "继续" : "Continue")
  alert.addButton(withTitle: zh ? "在访达中显示" : "Show in Finder")
  app.activate(ignoringOtherApps: true)
  let result = alert.runModal()
  if result == .alertThirdButtonReturn {
    let bundle = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent().appendingPathComponent("Hi-Skydive.app")
    if Bundle(url: bundle)?.bundleIdentifier == "dev.hh.hi-skydive" {
      NSWorkspace.shared.activateFileViewerSelecting([bundle])
    }
  }
  print(result == .alertSecondButtonReturn ? "approved" : "cancelled")
  exit(0)
}

let device = LocalDevice()
NSWorkspace.shared.notificationCenter.addObserver(
  forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
) { _ in
  if device.approved > 0 && !device.valid() { device.release() }
}
for event in [
  NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.willSleepNotification,
  NSWorkspace.screensDidSleepNotification,
] {
  NSWorkspace.shared.notificationCenter.addObserver(forName: event, object: nil, queue: .main) {
    _ in stop()
  }
}
DistributedNotificationCenter.default().addObserver(
  forName: Notification.Name("com.apple.screenIsLocked"), object: nil, queue: .main
) { _ in stop() }
DispatchQueue.global().async {
  while let line = readLine() {
    guard let message = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
    else { stop() }
    DispatchQueue.main.async { device.request(message) }
  }
  stop()
}
app.run()

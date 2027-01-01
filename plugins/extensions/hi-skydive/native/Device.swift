import AVFoundation
import AppKit
import Carbon
import UniformTypeIdentifiers

func send(_ id: Int, _ result: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: ["id": id, "result": result]) else {
    exit(1)
  }
  FileHandle.standardOutput.write(data + Data([10]))
}
func stop() -> Never { exit(0) }

// No window title or screenshot from the rest of the desktop leaves this
// process. A desktop gesture authorizes only the endpoints reviewed locally.
struct DesktopPoint: Equatable {
  let display: CGDirectDisplayID
  let position: CGPoint
  let pid: Int32
  let window: Int
  let bounds: CGRect
  var label: String {
    let name = NSRunningApplication(processIdentifier: pid)?.localizedName ?? "pid \(pid)"
    return "\(name) (#\(window))"
  }

  static func resolve(_ point: CGPoint) -> DesktopPoint? {
    let display = CGMainDisplayID()
    guard CGDisplayBounds(display).contains(point),
      let rows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]]
    else { return nil }
    for row in rows {
      guard let owner = row[kCGWindowOwnerPID as String] as? Int32,
        let number = row[kCGWindowNumber as String] as? Int,
        let raw = row[kCGWindowBounds as String] as? NSDictionary,
        let bounds = CGRect(dictionaryRepresentation: raw),
        bounds.contains(point), (row[kCGWindowAlpha as String] as? Double ?? 1) > 0
      else { continue }
      guard owner != getpid(), !protected(NSRunningApplication(processIdentifier:owner)?.bundleIdentifier)
      else { return nil }
      return DesktopPoint(display: display, position: point, pid: owner, window: number, bounds: bounds)
    }
    return nil
  }
}

final class LocalDevice: NSObject, NSWindowDelegate {
  var pid: Int32 = 0
  var window = 0
  var zh = false
  var agent = false
  private var observing = false
  private var desktopOnly = false
  private var sharesImage = false
  private var processing = false
  private var readDeadline = 0.0
  private var process: NSRunningApplication?
  private var readableByAgent: Bool {
    agent && !observing && process?.isTerminated == false && lock == -1 && alive()
  }
  private var readable: Bool {
    observing && !agent && process?.isTerminated == false && alive()
      && ProcessInfo.processInfo.systemUptime < readDeadline
  }
  private let cursor = AgentCursor()
  private var taskCursor = false
  private var allowRun = false
  private var automaticWindow = false
  private var windowPath = [Int]()
  private var generation = 1
  private var beforeInput: (ids: Set<Int>, front: pid_t?, events: [UInt32])?
  private var clipboardVersion: Int?
  private var endpoints = [DesktopPoint]()
  private var targetsUnchanged: Bool {
    endpoints.allSatisfy { DesktopPoint.resolve($0.position) == $0 }
  }
  var selectedName = ""
  var player: AVPlayer?
  var turn = 1
  var approved = 0
  var consumed = 0
  var deadline = 0.0
  var lock: Int32 = -1
  var baseline = NSRect.zero
  var foreground: pid_t?
  private lazy var shareWindow: NSWindow = {
    let panel = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 460, height: 78),
      styleMask: [.titled, .closable], backing: .buffered, defer: false)
    panel.title = "Hi-Skydive"
    panel.level = .floating
    panel.hidesOnDeactivate = false
    panel.isReleasedWhenClosed = false
    return panel
  }()
  let label = NSTextField(labelWithString: "")
  let play = NSButton()
  let manual = NSButton()
  func text(_ en: String, _ cn: String) -> String { zh ? cn : en }
  func windowWillClose(_ notification: Notification) { takeover() }
  @objc func pauseWatch() {
    guard observing else { return }
    FileHandle.standardOutput.write(Data("{\"method\":\"pauseWatch\"}\n".utf8))
    stop()
  }
  @objc func takeover() {
    cursor.hide()
    release()
    FileHandle.standardOutput.write(Data("{\"method\":\"takeover\"}\n".utf8))
    stop()
  }
  func present(_ title: String, _ message: String, _ approve: String, _ accessory: NSView? = nil)
    -> Bool
  {
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = message
    alert.accessoryView = accessory
    alert.addButton(withTitle: text("Cancel", "取消"))
    alert.addButton(withTitle: approve)
    app.activate(ignoringOtherApps: true)
    return alert.runModal() == .alertSecondButtonReturn
  }

  func alive() -> Bool {
    guard !IsSecureEventInputEnabled() else { return false }
    if desktopOnly {
      return CGDisplayIsAsleep(CGMainDisplayID()) == 0
        && !protected(NSWorkspace.shared.frontmostApplication?.bundleIdentifier)
    }
    if sharesImage {
      guard let owner = NSRunningApplication(processIdentifier: pid), !owner.isTerminated,
        !protected(owner.bundleIdentifier) else { return false }
    }
    guard
      let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(window))
        as? [[String: Any]]
    else { return false }
    return rows.contains {
      $0[kCGWindowIsOnscreen as String] as? Bool == true
        && $0[kCGWindowNumber as String] as? Int == window
        && $0[kCGWindowOwnerPID as String] as? Int32 == pid
    }
  }

  private func chooseAccess(_ title: String, _ chooser: NSPopUpButton) -> Bool {
    let alert = NSAlert()
    alert.icon = NSImage(systemSymbolName: "macwindow", accessibilityDescription: nil)
    alert.messageText = title
    alert.informativeText = text(
      "Allow reading, clicking, dragging, scrolling, editing and keyboard actions in this window, including batches? Its name, controls and requested OCR text go to the model. Clipboard, custom keys, menu commands, modified gestures, foreground and desktop actions require separate approval.",
      "允许助手读取所选窗口、点击、拖动、滚动、编辑和按键，包括批量操作吗？窗口名称、控件和按需识别的文字会发送给模型。剪贴板、自定义按键、菜单、带修饰键的手势、前台和桌面操作仍需单独确认。")
    if sharesImage {
      alert.informativeText += text(
        " Requested window images also go to the model.", " 请求的窗口截图也会发给模型。")
    }
    alert.accessoryView = chooser
    alert.addButton(withTitle: text("Cancel", "取消"))
    alert.addButton(withTitle: text("Allow for this task", "允许本次任务操作"))
    alert.addButton(withTitle: text("Ask each time", "逐次确认"))
    app.activate(ignoringOtherApps: true)
    switch alert.runModal() {
    case .alertSecondButtonReturn:
      allowRun = true
    case .alertThirdButtonReturn: allowRun = false
    default: return false
    }
    return true
  }

  func start(_ params: [String: Any]) -> Bool {
    guard window == 0, !desktopOnly else { return false }
    sharesImage = params["shareImage"] as? Bool == true
    zh = params["zh"] as? Bool == true
    agent = params["agent"] as? Bool == true
    let code = params["code"] as? String ?? ""
    let mode = params["readOnly"] as? String
    observing = mode == "watch" || mode == "inspect"
    let seconds = params["durationSeconds"] as? Int ?? 0
    guard agent || !code.isEmpty || observing,
      !observing || (!agent && params["test"] == nil && (1...28800).contains(seconds))
    else { return false }
    let origin = params["goal"] as? Bool == true ? "Goal" : text("Chat", "对话")
    let notice = text(
      "Only continue if \(code) matches the Hi-Skydive page. Share this window with that Runtime client.",
      "仅在 Hi-Skydive 页面显示相同号码 \(code) 时继续。将此窗口共享给对应的 Runtime 客户端。")
    if !agent && params["test"] as? Bool == true {
      guard present("Hi-Skydive · \(code)", notice, text("Choose a test video", "选择测试视频")) else {
        return false
      }
      let picker = NSOpenPanel()
      picker.allowedContentTypes = [.movie]
      picker.allowsMultipleSelection = false
      guard picker.runModal() == .OK, let url = picker.url, url.isFileURL else { return false }
      shareWindow.level = .normal
      shareWindow.setContentSize(NSSize(width: 460, height: 338))
      let video = NSView(frame: NSRect(x: 10, y: 88, width: 440, height: 240))
      let item = AVPlayer(url: url)
      item.isMuted = true
      player = item
      video.wantsLayer = true
      video.layer = AVPlayerLayer(player: item)
      shareWindow.contentView?.addSubview(video)
      play.title = "Play"
      play.target = self
      play.action = #selector(resume)
      play.isEnabled = false
      play.frame = NSRect(x: 10, y: 10, width: 90, height: 34)
      manual.title = text("Resume manually", "手动恢复")
      manual.target = self
      manual.action = #selector(toggle)
      manual.frame = NSRect(x: 108, y: 10, width: 160, height: 34)
      shareWindow.contentView?.addSubview(play)
      shareWindow.contentView?.addSubview(manual)
      pid = getpid()
    } else {
      guard let rows = params["windows"] as? [[String: Any]], !rows.isEmpty else { return false }
      let chooser = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 340, height: 28))
      for row in rows {
        guard let title = row["name"] as? String, let id = row["window"] as? Int else {
          return false
        }
        chooser.addItem(withTitle: "\(title)  (#\(id))")
      }
      let title = "Hi-Skydive · " + (agent ? origin : code)
      let automatic = params["automatic"] as? Bool == true
      if automatic {
        guard (agent || mode == "inspect"),rows.count==1,
          params["app"] != nil || params["title"] != nil else {return false}
      }
      if agent || (automatic && mode == "inspect") {
        if let name = params["app"] as? String {
          for row in rows {
            guard let owner = row["pid"] as? Int32, let running = NSRunningApplication(processIdentifier: owner),
              matches(running, name) else { return false }
          }
        }
        if automatic {
          allowRun = agent
          automaticWindow = agent && params["app"] != nil
        } else if !chooseAccess(title, chooser) { return false }
      } else if observing {
        let watch = mode == "watch"
        let condition = params["text"] as? String
        let task = condition.map { text("Text “\($0)”", "文字“\($0)”") }
          ?? text("Visual change", "画面变化")
        let scope = params["region"] == nil ? text("Full window", "整个窗口")
          : text("Region of the window", "窗口内的指定区域")
        let includeCurrent = params["includeCurrent"] as? Bool == true
        let initial = condition == nil ? "" : includeCurrent
          ? text(" Include current text.", " 包含当前文字。")
          : text(" Only new appearances.", " 仅新出现时提醒。")
        let question = params["question"] as? String ?? ""
        let kind = params["includeControls"] as? Bool == true
          ? text("Recognized text and controls go to the agent.", "识别到的文字和控件将发送给助手。")
          : text("Recognized text goes to the agent.", "识别到的文字将发送给助手。")
        let details = watch
          ? text("Watch for up to \(seconds) seconds. \(task).\(initial) The condition and result may appear in Chat and notifications.",
                 "最多观察 \(seconds) 秒。条件为\(task)。\(initial)观察条件和结果可能显示在会话和通知中。")
          : text("Read once. \(kind) \(question)", "单次识别。\(kind) \(question)")
        let privacy = sharesImage && !watch ? text("The requested image or crop goes to the model. No keyboard or mouse input.","请求的截图或裁剪区域会发送给模型，不允许键鼠操作。") : text("The whole window is captured locally. Images stay on this Mac. No mouse or keyboard input.",
                           "本机采集整个窗口，截图不会外发，不允许键鼠操作。")
        guard present("Hi-Skydive · " + origin, [details, scope, privacy].joined(separator: "\n"),
                      text("Allow read-only", "允许只读"), chooser) else { return false }
      } else if !present(title, notice, text("Share read-only", "只读共享"), chooser) {
        return false
      }
      guard rows.indices.contains(chooser.indexOfSelectedItem) else { return false }
      let row = rows[chooser.indexOfSelectedItem]
      guard let owner = row["pid"] as? Int32, let id = row["window"] as? Int else { return false }
      pid = owner
      window = id
      selectedName = row["name"] as? String ?? ""
      if agent {
        process = NSRunningApplication(processIdentifier: pid)
        guard alive() else { stop() }
        taskCursor = params["taskCursor"] as? Bool == true
        if taskCursor { cursor.bind(pid: pid, window: window, activity: .loading) }
        if automaticWindow, allowRun, sharesImage, params["followWindows"] as? Bool == true,
          let owner = process, !owner.isTerminated, let bundle = owner.bundleIdentifier,
          row["bundle"] as? String == bundle {
          windowPath = [window]
        }
        return true
      }
      if observing {
        process = NSRunningApplication(processIdentifier: pid)
        readDeadline = ProcessInfo.processInfo.systemUptime + Double(seconds)
        guard readable else { return false }
        if mode == "inspect" { return true }
      }
      label.stringValue = text("Sharing window", "正在共享窗口") + " #\(window)"
      if observing {
        label.stringValue = text("Watching ", "正在观察 ") + selectedName
        + " · " + ((params["text"] as? String) ?? text("Visual change", "画面变化"))
      }
      label.lineBreakMode = .byTruncatingMiddle
      label.toolTip = label.stringValue
    }
    label.frame = NSRect(x: 16, y: 48, width: 430, height: 22)
    shareWindow.contentView?.addSubview(label)
    if observing {
      let pause = NSButton(title: text("Pause", "暂停"), target: self, action: #selector(pauseWatch))
      pause.frame = NSRect(x: 194, y: 10, width: 100, height: 34)
      shareWindow.contentView?.addSubview(pause)
    }
    let button = NSButton(
      title: text("Stop sharing", "停止共享"), target: self, action: #selector(takeover))
    button.frame = NSRect(x: 300, y: 10, width: 150, height: 34)
    shareWindow.contentView?.addSubview(button)
    shareWindow.delegate = self
    shareWindow.center()
    shareWindow.makeKeyAndOrderFront(nil)
    if player != nil { window = shareWindow.windowNumber }
    guard alive() else { stop() }
    DispatchQueue.main.asyncAfter(deadline: .now() + (observing ? Double(seconds) : 35 * 60)) {
      stop()
    }
    Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { _ in
      if !(self.observing ? self.readable : self.alive()) { stop() }
      if self.approved > 0 && !self.valid() { self.release() }
      if let player = self.player {
        self.label.stringValue =
          String(format: "%.1f s", self.progress()) + " · "
          + (player.rate > 0 ? self.text("Playing", "播放中") : self.text("Paused", "暂停"))
        self.manual.title =
          player.rate > 0 ? self.text("Pause", "暂停") : self.text("Resume manually", "手动恢复")
      }
    }
    return true
  }

  func progress() -> Double {
    let seconds = player?.currentTime().seconds ?? 0
    return seconds.isFinite ? seconds : 0
  }
  func paused() -> Bool {
    guard let player, let item = player.currentItem else { return false }
    return player.timeControlStatus == .paused && item.status == .readyToPlay
      && item.duration.seconds.isFinite && progress() + 1 < item.duration.seconds
  }
  func release() {
    beforeInput = nil
    endpoints.removeAll()
    clipboardVersion = nil
    approved = 0
    play.isEnabled = false
    if lock != -1 {
      close(lock)
      lock = -1
    }
  }
  func valid() -> Bool {
    return approved == turn && lock != -1 && paused() && alive()
      && ProcessInfo.processInfo.systemUptime < deadline && app.modalWindow == nil
      && shareWindow.attachedSheet == nil && shareWindow.frame == baseline
      && NSWorkspace.shared.frontmostApplication?.processIdentifier == foreground
  }
  func confirm(_ epoch: Int) -> Bool {
    guard lock == -1, epoch == turn, paused(), alive() else { return false }
    guard
      present(
        "Hi-Skydive", text("Allow one Play on this test video?", "允许在当前测试视频上执行一次播放吗？"),
        text("Play once", "播放一次")),
      paused(), epoch == turn, alive()
    else { return false }
    guard acquireWriter() else { return false }
    baseline = shareWindow.frame
    foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    approved = turn
    deadline = ProcessInfo.processInfo.systemUptime + 6
    play.isEnabled = true
    return true
  }
  func acquireWriter() -> Bool {
    let path = (NSTemporaryDirectory() as NSString).appendingPathComponent("hi-skydive.writer")
    lock = open(path, O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard lock != -1, flock(lock, LOCK_EX | LOCK_NB) == 0 else {
      release()
      return false
    }
    return true
  }
  private func reserveAction() -> Bool {
    guard agent, lock == -1, alive(), acquireWriter() else { return false }
    deadline = ProcessInfo.processInfo.systemUptime + 30
    return true
  }
  // Include hidden windows. Reappearing documents are not new children.
  private func ownedWindows() -> [Int: [String: Any]]? {
    guard let rows = CGWindowListCopyWindowInfo(.optionAll, kCGNullWindowID) as? [[String: Any]]
    else { return nil }
    var owned = [Int: [String: Any]]()
    for row in rows where row[kCGWindowOwnerPID as String] as? Int32 == pid {
      guard let id = row[kCGWindowNumber as String] as? Int else { return nil }
      owned[id] = row
    }
    return owned
  }

  private var inputCounters: [UInt32] {
    let events: [CGEventType] = [.leftMouseDown, .rightMouseDown, .otherMouseDown, .keyDown, .scrollWheel]
    return events.map { CGEventSource.counterForEventType(.hidSystemState, eventType: $0) }
  }

  private func beginAction(_ args: [String: Any]) -> Bool {
    guard !desktopOnly, allowRun, reserveAction() else { return false }
    cursor.setActivity(.idle)
    if args["trackWindows"] as? Bool == true, windowPath.last == window,
      let rows = ownedWindows(), rows[window] != nil {
      beforeInput = (Set(rows.keys), NSWorkspace.shared.frontmostApplication?.processIdentifier, inputCounters)
    }
    return true
  }

  // One transition per reserved action. Never reactivate a process, transfer
  // a manual grant or retain the old window's writer on the new surface.
  private func followWindow(_ args: [String: Any]) -> [String: Any] {
    let denied = ["error": "target_lost"]
    guard let before = beforeInput, windowPath.last == window, automaticWindow, agent,
      sharesImage, allowRun, !observing, !desktopOnly, !processing, lock != -1,
      ProcessInfo.processInfo.systemUptime < deadline, !IsSecureEventInputEnabled(),
      let owner = process, !owner.isTerminated, !owner.isHidden, owner.processIdentifier == pid,
      let bundle = owner.bundleIdentifier, !protected(bundle), args["bundle"] as? String == bundle,
      args["pid"] as? Int32 == pid, args["window"] as? Int == window,
      let next = args["next"] as? Int, next > 0, next != window,
      let returning = args["returning"] as? Bool,
      let rows = ownedWindows(), let row = rows[next],
      row[kCGWindowLayer as String] as? Int == 0,
      row[kCGWindowIsOnscreen as String] as? Bool == true,
      NSWorkspace.shared.frontmostApplication?.processIdentifier == before.front,
      inputCounters == before.events
    else { return denied }
    if returning {
      guard windowPath.dropLast().last == next, before.ids.contains(next), rows[window] == nil
      else { return denied }
      windowPath.removeLast()
    } else {
      guard !before.ids.contains(next), !windowPath.contains(next), rows[window] != nil
      else { return denied }
      windowPath.append(next)
    }
    release()
    cursor.hide()
    window = next
    generation += 1
    if taskCursor { cursor.bind(pid: pid, window: window, activity: .loading) }
    return ["pid": pid, "bundle": bundle, "window": window, "generation": generation]
  }
  private func describe(_ step: [String: Any]) -> String? {
    guard let action = step["action"] as? String else { return nil }
    let point: String?
    if let x = step["x"] as? Int, let y = step["y"] as? Int {
      point = "(\(x), \(y))"
    } else { point = nil }
    let control = step["control"] as? String
    let value = step["value"] as? String ?? step["text"] as? String
    let verb: String
    let mods = (step["modifiers"] as? [String] ?? []).map { $0 + " + " }.joined()
    let operation = step["delivery"] as? String
    let mode = operation == "fallback" ? text(" (foreground if refused)", "（后台拒绝时转前台）")
      : operation == "foreground" ? text(" (foreground)", "（前台）") : ""
    switch action {
    case "menu":
      guard let path = step["path"] as? [String], (1...16).contains(path.count) else { return nil }
      return text("Run app menu command", "执行应用菜单命令") + "  " +
        path.map { "「\($0)」" }.joined(separator: " → ")
    case "hover":
      guard let point else { return nil }
      return text("Move pointer and hover", "移动鼠标并悬停") + "  " + point
    case "click", "double_click", "triple_click", "right_click", "middle_click":
      guard let target = control ?? point else { return nil }
      switch action {
      case "double_click": verb = text("Double-click", "双击")
      case "triple_click": verb = text("Triple-click", "三击")
      case "right_click": verb = text("Right-click", "右键点击")
      case "middle_click": verb = text("Middle-click", "中键点击")
      default: verb = text("Click", "点击")
      }
      return "\(mods)\(verb)\(mode)  \(target)"
    case "drag":
      guard let point, let x = step["toX"] as? Int, let y = step["toY"] as? Int else { return nil }
      let buttons = ["left": text("Left", "左键"), "middle": text("Middle", "中键"), "right": text("Right", "右键")]
      guard let button = buttons[step["button"] as? String ?? "left"] else { return nil }
      let duration = step["durationMs"] as? Int ?? 500
      let count = step["steps"] as? Int ?? 20
      return "\(mods)\(button) " + text("drag", "拖动") + "\(mode)  \(point) → (\(x), \(y))" +
        "\n\(duration) ms · \(count) " + text("steps", "步")
    case "scroll":
      let focus = step["focus"] as? Bool == true ? text("Current focus", "当前焦点") : nil
      guard let target = point ?? control ?? focus, let direction = step["direction"] as? String,
        let amount = step["amount"] as? Int else { return nil }
      let arrows = ["up": "↑", "down": "↓", "left": "←", "right": "→"]
      guard let arrow = arrows[direction] else { return nil }
      let unit = step["by"] as? String == "page" ? text("pages", "页") : text("lines", "行")
      return text("Scroll", "滚动") + "\(mode)  \(target) \(arrow) × \(amount) \(unit)"
    case "set", "type":
      guard let control, let value else { return nil }
      if action == "set" && value.isEmpty { return text("Clear", "清空") + "  " + control }
      verb = action == "set" ? text("Replace value", "替换内容") : text("Type text", "输入文本")
      return "\(verb)  \(control)\n「\(value)」"
    case "expect", "insert", "clipboard_write":
      guard let value, !value.isEmpty else { return nil }
      if action == "expect" { verb = text("Check for text", "检查文本") }
      else if action == "insert" { verb = text("Insert at caret", "在光标处插入") }
      else { verb = text("Replace the system clipboard with this text", "用以下文本覆盖系统剪贴板") }
      return "\(verb)\n「\(value)」"
    case "key", "press_key":
      guard let key = step["key"] as? String else { return nil }
      let chord = ((step["modifiers"] as? [String] ?? []) + [key]).joined(separator: " + ")
      return text("Press", "按键") + "  " + chord
    case "shortcut":
      guard let name = step["shortcut"] as? String else { return nil }
      return ["find": text("Find", "查找"), "select_all": text("Select all", "全选"),
              "undo": text("Undo", "撤销"), "save": text("Save", "保存")][name]
    case "redo": return text("Redo", "重做")
    case "copy": return text("Copy selection to the system clipboard", "复制所选内容并覆盖系统剪贴板")
    case "cut": return text("Cut selection to the system clipboard", "剪切所选内容并覆盖系统剪贴板")
    case "paste": return text("Paste from the system clipboard into this window", "将系统剪贴板内容粘贴到此窗口")
    case "clipboard_read":
      return text("Read system clipboard text and send it to the model", "读取系统剪贴板文本并发送给模型")
    default: return nil
    }
  }

  @objc func acceptAction() { app.stopModal(withCode: .alertSecondButtonReturn) }
  @objc func declineAction() { app.stopModal(withCode: .alertFirstButtonReturn) }

  private func reviewAction(_ message: String, _ scroll: NSScrollView) -> Bool {
    // A regular NSAlert can switch Stage Manager sets and invalidate the
    // reviewed frame. Set nonactivatingPanel when creating the window.
    let panel = NSPanel(contentRect: .zero, styleMask: [.titled, .nonactivatingPanel],
                        backing: .buffered, defer: false)
    panel.title = "Hi-Skydive"
    panel.hidesOnDeactivate = false
    panel.collectionBehavior = [.canJoinAllApplications, .moveToActiveSpace, .transient]
    panel.level = .modalPanel
    let title = NSTextField(labelWithString: text("Allow this action?", "允许本次操作？"))
    title.font = .boldSystemFont(ofSize: NSFont.systemFontSize)
    let details = NSTextField(wrappingLabelWithString: message)
    details.preferredMaxLayoutWidth = 370
    let cancel = NSButton(title: text("Cancel", "取消"), target: self, action: #selector(declineAction))
    cancel.keyEquivalent = "\u{1b}"
    let approve = NSButton(title: text("Allow once", "仅允许这一次"), target: self, action: #selector(acceptAction))
    let buttons = NSStackView(views: [NSView(), cancel, approve])
    buttons.orientation = .horizontal
    let stack = NSStackView(views: [title, details, scroll, buttons])
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 14
    stack.edgeInsets = NSEdgeInsets(top: 20, left: 20, bottom: 20, right: 20)
    scroll.heightAnchor.constraint(equalToConstant: 156).isActive = true
    for view in [details, scroll, buttons] as [NSView] {
      view.widthAnchor.constraint(equalToConstant: 370).isActive = true
    }
    panel.contentView = stack
    panel.setContentSize(NSSize(width: 410, height: stack.fittingSize.height))
    panel.initialFirstResponder = cancel
    panel.center()
    panel.orderFrontRegardless()
    defer { panel.orderOut(nil) }
    return app.runModal(for: panel) == .alertSecondButtonReturn
  }

  func confirmAction(_ args: [String: Any]) -> Bool {
    guard agent, lock == -1, alive(), let steps = args["steps"] as? [[String: Any]],
      (1...12).contains(steps.count) else { return false }
    let sensitive = ["copy", "cut", "paste", "clipboard_write", "clipboard_read", "press_key"]
    let special = steps.contains { sensitive.contains($0["action"] as? String ?? "") }
    let desktop = steps.contains { $0["scope"] as? String == "desktop" }
    let menu = steps.contains { $0["action"] as? String == "menu" }
    let front = menu || steps.contains {
      $0["action"] as? String == "hover" || $0["delivery"] != nil
    }
    let modified = steps.contains { ($0["modifiers"] as? [String])?.isEmpty == false }
    guard !desktopOnly || desktop else { return false }
    guard !allowRun || special || desktop || front || modified,
      !(special || desktop) || steps.count == 1 else { return false }
    // The overlay must not appear in desktop hit tests or follow the real pointer.
    if desktop || front || modified { cursor.hide() }
    else { cursor.setActivity(.paused) }
    var points = [DesktopPoint]()
    if desktop {
      let step = steps[0]
      guard let x = step["x"] as? Int, let y = step["y"] as? Int,
        let start = DesktopPoint.resolve(CGPoint(x: x, y: y)) else { return false }
      points.append(start)
      if step["action"] as? String == "drag" {
        guard let toX = step["toX"] as? Int, let toY = step["toY"] as? Int,
          let end = DesktopPoint.resolve(CGPoint(x: toX, y: toY)) else { return false }
        points.append(end)
      }
    }
    var lines = [String]()
    for (index, step) in steps.enumerated() {
      guard let detail = describe(step) else { return false }
      lines.append("\(index + 1). \(detail)")
    }
    let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 370, height: 156))
    scroll.hasVerticalScroller = true
    let review = NSTextView(frame: scroll.bounds)
    review.isEditable = false
    review.isRichText = false
    review.isVerticallyResizable = true
    review.autoresizingMask = [.width]
    review.textContainer?.widthTracksTextView = true
    review.font = .systemFont(ofSize: NSFont.systemFontSize)
    review.string = lines.joined(separator: "\n\n")
    scroll.documentView = review
    var warning = text("Review all steps. Completed steps cannot be rolled back.",
                       "请核对所有步骤。已完成的操作不会自动回滚。")
    if desktop {
      warning = text(
        "One action on the primary desktop, possibly outside the shared window. The driver captures the screen locally and may move the real pointer or switch apps.",
        "仅允许一次主屏幕操作，可能超出共享窗口。驱动将在本机截取屏幕，可能移动真实鼠标或切换应用。")
        + "\n" + points.map(\.label).joined(separator: " → ")
    } else if front {
      warning = text(
        "This operation or batch can bring the app forward and move the real pointer. App menus can affect other windows, files or the clipboard.",
        "本次操作或整批步骤可能将应用切到前台并移动真实鼠标。应用菜单可能影响其他窗口、文件或剪贴板。")
    } else if special {
      warning = text("This action can read or replace your system clipboard. Check for sensitive data.",
                     "此操作可能读取或覆盖系统剪贴板，请确认不含敏感信息。")
    }
    let count = special || menu ? NSPasteboard.general.changeCount : nil
    let approved = reviewAction("\(selectedName) (#\(window))\n\n\(warning)", scroll)
    guard approved, count == nil || count == NSPasteboard.general.changeCount, reserveAction()
    else { return false }
    cursor.setActivity(.idle)
    endpoints = points
    clipboardVersion = count
    return true
  }
  @objc func resume() {
    guard valid() else {
      release()
      return
    }
    consumed = turn
    approved = 0
    play.isEnabled = false
    player?.play()
  }
  @objc func toggle() {
    release()
    turn += 1
    if player?.rate == 0 { player?.play() } else { player?.pause() }
  }
  func request(_ message: [String: Any]) {
    // Visual notifications have no request ID and cannot authorize input.
    if message["method"] as? String == "cursor", message["id"] == nil {
      if agent, lock != -1, endpoints.isEmpty, ProcessInfo.processInfo.systemUptime < deadline,
        let mark = message["params"] as? [String: Any] {
        cursor.show(mark, pid: pid, window: window)
      }
      return
    }
    guard let id = message["id"] as? Int, let method = message["method"] as? String,
      let args = message["params"] as? [String: Any]
    else { stop() }
    switch method {
    case "startDesktop":
      guard window == 0, !agent, !observing, !IsSecureEventInputEnabled() else { stop() }
      desktopOnly = true
      agent = true
      zh = args["zh"] as? Bool == true
      selectedName = text("Desktop", "桌面")
      send(id, ["ready": true])
    case "resolveApp":
      resolveApp(id,args)
    case "boundApp":
      // Discovery is closed after start. Only the original process may be
      // queried or reactivated, before taking the writer lock. Never launch.
      guard automaticWindow, allowRun, lock == -1, window > 0,
        args["window"] as? Int == window, args["pid"] as? Int32 == pid,
        args["open"] == nil, let owner = process, !owner.isTerminated,
        let bundle = owner.bundleIdentifier, args["bundle"] as? String == bundle
      else {
        send(id, ["error": "target_lost"])
        return
      }
      guard !IsSecureEventInputEnabled(), !protected(bundle) else {
        send(id, ["error": "denied"])
        return
      }
      if args["activate"] as? Bool == true {
        if owner.isHidden { owner.unhide() }
        owner.activate(options: [])
      }
      send(id, ["pids": [pid], "bundle": bundle, "active": owner.isActive, "hidden": owner.isHidden])
    case "start":
      guard start(args) else {
        send(id, ["cancelled": true])
        return
      }
      send(id, ["pid": pid, "window": window, "allowRun": allowRun, "cursor": agent,
                "taskCursor": taskCursor])
    case "readTarget":
      guard readable else { stop() }
      send(id, ["pid": pid, "window": window])
    case "sameRegion":
      guard readableByAgent, !processing else { stop() }
      send(id, ["same": WindowVision.sameRegion(args)])
    case "overlay":
      guard automaticWindow, allowRun, sharesImage, readableByAgent, !processing else { stop() }
      send(id, WindowVision.overlay(args))
    case "grid", "ocr":
      guard (readable || (method == "ocr" && (readableByAgent || (desktopOnly && alive())))), !processing else { stop() }
      processing = true
      DispatchQueue.global(qos: .utility).async {
        let result = WindowVision.analyze(args, grid: method == "grid")
        DispatchQueue.main.async {
          guard self.readable || (method == "ocr" && (self.readableByAgent || (self.desktopOnly && self.alive()))) else { stop() }
          self.processing = false
          send(id, result)
        }
      }
    case "beginAction": send(id, ["approved": beginAction(args)])
    case "followWindow": send(id, followWindow(args))
    case "confirmAction": send(id, ["approved": confirmAction(args)])
    case "validate":
      guard agent else { stop() }
      if !alive() {
        // A minimized window may temporarily disappear from the on-screen
        // inventory. This response never grants read or write access.
        guard automaticWindow, lock == -1, process?.isTerminated == false,
          !IsSecureEventInputEnabled(), !protected(process?.bundleIdentifier)
        else { stop() }
        send(id, ["error": "window_not_ready"])
        return
      }
      let current = clipboardVersion == nil || clipboardVersion == NSPasteboard.general.changeCount
      let display = CGDisplayBounds(CGMainDisplayID())
      send(id, ["pid": pid, "window": window, "primary": CGMainDisplayID(), "width": Int(display.width), "height": Int(display.height),
                "writable": current && lock != -1 && targetsUnchanged && ProcessInfo.processInfo.systemUptime < deadline])
    case "confirm": send(id, ["approved": confirm(args["turn"] as? Int ?? -1)])
    case "release":
      release()
      let reset = args["hideCursor"] as? Bool == true
      if taskCursor {
        cursor.resume(pid: pid, window: window, reset: reset)
      } else if reset { cursor.hide() }
      else { cursor.setActivity(.idle) }
      send(id, [:])
    case "finishCursor":
      guard taskCursor, lock == -1 else { stop() }
      taskCursor = false
      cursor.finish { send(id, [:]) }
    case "state":
      guard alive() else { stop() }
      send(
        id,
        [
          "turn": turn, "paused": paused(), "approved": valid(), "consumed": consumed,
          "playing": player?.timeControlStatus == .playing, "progress": progress(),
        ])
    default: stop()
    }
  }
}

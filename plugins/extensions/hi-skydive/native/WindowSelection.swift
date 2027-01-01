import AppKit
import Carbon

private func names(_ url: URL, localized: Bool) -> [String] {
  var values = [url.deletingPathExtension().lastPathComponent]
  guard let bundle = Bundle(url: url) else { return values }
  if let id = bundle.bundleIdentifier { values.append(id) }
  for key in ["CFBundleDisplayName", "CFBundleName"] {
    if let value = bundle.object(forInfoDictionaryKey: key) as? String { values.append(value) }
  }
  if localized {
    // Ask Foundation for the InfoPlist table in each supported language.
    // The helper's own language can differ from Finder's, and a table
    // can be packaged as either individual .strings files or a .loctable.
    for language in ["zh-Hans", "zh-Hant", "en"] {
      for key in ["CFBundleDisplayName", "CFBundleName"] {
        let resource = LocalizedStringResource(
          String.LocalizationValue(key), table: "InfoPlist", locale: Locale(identifier: language),
          bundle: .atURL(url))
        let value = String(localized: resource)
        if !value.isEmpty && value != key { values.append(value) }
      }
    }
  }
  return values
}

// Accept a short product name only when both the bundle ID and a display
// name identify it. Never use a substring match to launch an application.
private func productName(_ name: String, _ bundle: String?, _ names: [String]) -> Bool {
  guard !name.isEmpty, !name.contains("."),
    bundle?.split(separator: ".").last?.lowercased() == name.lowercased()
  else { return false }
  return names.contains { $0.lowercased().hasSuffix(" " + name.lowercased()) }
}

func matches(_ running: NSRunningApplication, _ name: String) -> Bool {
  let candidates = [
    running.localizedName, running.bundleURL?.deletingPathExtension().lastPathComponent,
    running.bundleIdentifier,
  ].compactMap { $0 }
  if candidates.contains(where: { $0.caseInsensitiveCompare(name) == .orderedSame })
    || productName(name, running.bundleIdentifier, candidates)
  { return true }
  guard let url = running.bundleURL else { return false }
  return names(url, localized: !name.utf8.allSatisfy { $0 < 128 }).contains {
    $0.caseInsensitiveCompare(name) == .orderedSame
  }
}

// Only explicit open and app inventory queries look up installed apps. The caller
// cannot supply a file, URL, executable path, command arguments or environment.
private func installed(_ name: String) -> [URL] {
  guard !name.isEmpty, !name.contains("/"), !name.contains(":"), !name.contains("\\") else {
    return []
  }
  let fm = FileManager.default
  let folders = [
    "/Applications", "/System/Applications", "/System/Applications/Utilities",
    fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications").path,
  ]
  let roots = folders.map { URL(fileURLWithPath: $0, isDirectory: true) }
  if name.contains("."), let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: name),
    url.pathExtension == "app",
    roots.contains(where: { $0.path == url.deletingLastPathComponent().path }),
    Bundle(url: url)?.bundleIdentifier?.caseInsensitiveCompare(name) == .orderedSame
  {
    return [url]
  }
  var urls = [URL]()
  for root in roots {
    guard
      let files = try? fm.contentsOfDirectory(
        at: root, includingPropertiesForKeys: [.isApplicationKey, .isSymbolicLinkKey],
        options: .skipsHiddenFiles)
    else { continue }
    for url in files where url.pathExtension == "app" {
      guard let info = try? url.resourceValues(forKeys: [.isApplicationKey, .isSymbolicLinkKey]),
        info.isApplication == true, info.isSymbolicLink != true
      else { continue }
      let candidates = names(url, localized: !name.utf8.allSatisfy { $0 < 128 })
      if candidates.contains(where: { $0.caseInsensitiveCompare(name) == .orderedSame })
        || productName(name, Bundle(url: url)?.bundleIdentifier, candidates)
      {
        urls.append(url)
      }
    }
  }
  return urls
}

// Some embedded apps also register as regular applications with their
// host's display name. Only collapse a match inside another matched bundle.
func applicationMatches<T>(
  _ candidates: [T], _ name: String, bundle: (T) -> String?, url: (T) -> URL?
) -> [T] {
  guard candidates.count > 1 else { return candidates }
  let exact = candidates.filter { bundle($0)?.caseInsensitiveCompare(name) == .orderedSame }
  if !exact.isEmpty { return exact }
  let paths = candidates.map { url($0)?.standardizedFileURL.resolvingSymlinksInPath().path }
  let hosts = paths.compactMap { $0.map { $0 + "/Contents/" } }
  return zip(candidates, paths).compactMap { candidate, path in
    if let path, hosts.contains(where: { path.hasPrefix($0) }) { return nil }
    return candidate
  }
}

func isThumbnailSize(_ rect: CGRect) -> Bool {
  rect.width <= 320 && rect.height <= 320
}

private func resolved(_ apps: [NSRunningApplication], geometry: Bool) -> [String: Any] {
  let pids = apps.map(\.processIdentifier)
  var thumbnails = [Int]()
  var sizes = [String: [Int]]()
  if geometry,
    let rows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]]
  {
    for row in rows {
      guard let owner = row[kCGWindowOwnerPID as String] as? Int32,
        pids.contains(owner),
        let id = row[kCGWindowNumber as String] as? Int,
        let raw = row[kCGWindowBounds as String] as? NSDictionary,
        let rect = CGRect(dictionaryRepresentation: raw)
      else { continue }
      sizes[String(id)] = [Int(rect.width), Int(rect.height)]
      if isThumbnailSize(rect)
        && !apps.contains(where: { $0.processIdentifier == owner && $0.isActive })
      {
        thumbnails.append(id)
      }
    }
  }
  var result: [String: Any] = ["pids": pids, "thumbnails": thumbnails, "sizes": sizes]
  if apps.count == 1, let target = apps.first {
    result["bundle"] = target.bundleIdentifier
    result["active"] = target.isActive
    result["hidden"] = target.isHidden
  }
  return result
}

extension LocalDevice {
  func resolveApp(_ id: Int, _ args: [String: Any]) {
    guard let name = args["app"] as? String, !name.isEmpty, window == 0 else { stop() }
    guard !IsSecureEventInputEnabled() else {
      send(id, ["error": "denied"])
      return
    }
    let running: [NSRunningApplication]
    if let pid = args["pid"] as? Int32 {
      guard let target = NSRunningApplication(processIdentifier: pid), !target.isTerminated,
        target.activationPolicy == .regular, matches(target, name)
      else {
        send(id, ["error": "target_lost"])
        return
      }
      running = [target]
    } else {
      let matchesByName = NSWorkspace.shared.runningApplications.filter {
        !$0.isTerminated && $0.activationPolicy == .regular && matches($0, name)
      }
      running = applicationMatches(matchesByName, name, bundle: \.bundleIdentifier, url: \.bundleURL)
    }
    let geometry = args["inventory"] as? Bool != true || running.first?.bundleIdentifier == nil
    if args["open"] as? Bool == true {
      guard args["activate"] as? Bool == true, !IsSecureEventInputEnabled() else {
        send(id, ["error": "open_failed"])
        return
      }
      guard running.count <= 1 else {
        send(id, ["error": "ambiguous_app"])
        return
      }
      // Resolve before activating. Reopen a running app only when the driver
      // verified that this very process has no windows.
      if !geometry && !running.isEmpty && args["pid"] == nil {
        send(id, resolved(running, geometry: false))
        return
      }
      let urls = running.isEmpty ? installed(name) : running.compactMap(\.bundleURL)
      guard let url = urls.first else {
        send(id, ["pids": []])
        return
      }
      guard urls.count == 1 else {
        send(id, ["error": "ambiguous_app"])
        return
      }
      guard !protected(Bundle(url: url)?.bundleIdentifier) else {
        send(id, ["error": "denied"])
        return
      }
      zh = args["zh"] as? Bool == true
      if running.isEmpty && args["automatic"] as? Bool != true
        && !present(
          "Hi-Skydive", text("Open ", "打开应用 ") + url.lastPathComponent + "?", text("Open", "打开"))
      {
        send(id, ["cancelled": true])
        return
      }
      if let existing = running.first, existing.isHidden { existing.unhide() }
      let config = NSWorkspace.OpenConfiguration()
      config.activates = true
      config.createsNewApplicationInstance = false
      NSWorkspace.shared.openApplication(at: url, configuration: config) { target, error in
        DispatchQueue.main.async {
          guard error == nil, let target, !target.isTerminated,
            target.bundleURL?.standardizedFileURL == url.standardizedFileURL,
            running.first == nil || running.first?.processIdentifier == target.processIdentifier
          else {
            send(id, ["error": "open_failed"])
            return
          }
          var result = resolved([target], geometry: geometry)
          result["launched"] = true
          send(id, result)
        }
      }
      return
    }
    if args["activate"] as? Bool == true {
      guard running.count == 1, running.first?.processIdentifier == args["pid"] as? Int32 else {
        send(id, ["error": "target_lost"])
        return
      }
      let target = running[0]
      guard !protected(target.bundleIdentifier) else {
        send(id, ["error": "denied"])
        return
      }
      if target.isHidden { target.unhide() }
      target.activate(options: [])
    }
    var result = resolved(running, geometry: geometry)
    // The driver's inventory can use a different language. A unique
    // installed match is a filter only and never supplies a running PID.
    if running.isEmpty, args["inventory"] as? Bool == true,
      args["lookupInstalled"] as? Bool == true, args["activate"] as? Bool == false
    {
      let urls = installed(name)
      if urls.count == 1, let url = urls.first {
        result["bundle"] = Bundle(url: url)?.bundleIdentifier
      }
    }
    send(id, result)
  }
}

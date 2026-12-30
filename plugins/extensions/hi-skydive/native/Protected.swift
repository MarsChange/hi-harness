import Foundation

func protected(_ bundle: String?) -> Bool {
  guard let id = bundle?.lowercased() else { return false }
  return [
    "com.apple.loginwindow", "com.apple.securityagent", "com.apple.passwords",
    "com.apple.keychainaccess", "com.apple.systempreferences", "com.agilebits.", "com.1password.",
    "com.bitwarden.", "dev.hh.hi-skydive",
  ].contains { id.hasPrefix($0) }
}

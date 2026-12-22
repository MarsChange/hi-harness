import AppKit
import Foundation

struct CollectorConfig {
    let url: String
    let token: String
    let queuePath: String
    var statusPath: String {
        URL(fileURLWithPath: queuePath).deletingLastPathComponent().appendingPathComponent("status.json").path
    }
    let agentId: String? = "default"
}

struct BridgeError: Error { let code: String }

enum CollectorApp {
    static func request(_ config: CollectorConfig, _ path: String) -> URLRequest {
        URLRequest(url: URL(string: config.url + path)!)
    }
}

@main struct QoderCnRoutes {
    struct Request: Decodable {
        let method: String
        let verb: String
        let path: String
    }

    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        Task { @MainActor in
            do {
                let args = CommandLine.arguments
                guard args.count >= 5 else {
                    fputs("Usage: qodercn-routes <requestsJson> <runtimeUrl> <hostToken> <dataDir>\n", stderr)
                    exit(2)
                }
                let requests = try JSONDecoder().decode([Request].self, from: Data(args[1].utf8))
                for request in requests {
                    precondition(request.method == "chatRequest")
                    precondition(DesktopLocation.allowsQoderCnRoute(verb: request.verb, path: request.path), request.path)
                    let otherVerb = request.verb == "GET" ? "POST" : "GET"
                    precondition(!DesktopLocation.allowsQoderCnRoute(verb: otherVerb, path: request.path), request.path)
                }
                for path in [
                    "/v1/harness-installations/qodercn/connect",
                    "/v1/harness-installations/qodercn/install/cancel/extra",
                    "/v1/harness-installations/qodercn/configure/cancel/extra",
                    "/v1/harness-installations/qodercn/install?force=true",
                    "/v1/runtime-profiles?kind=qodercn&view=other",
                    "/v1/runtime-profiles?kind=qodercn&view=main&profileId=../other",
                    "/v1/runtime-profiles?kind=qodercn&kind=codex",
                    "/v1/runtime-profiles?kind=qodercn\n",
                ] {
                    for verb in ["GET", "POST"] {
                        precondition(!DesktopLocation.allowsQoderCnRoute(verb: verb, path: path), path)
                    }
                }

                let config = CollectorConfig(
                    url: args[2],
                    token: args[3],
                    queuePath: args[4] + "/queue.sqlite"
                )
                let accounts = DesktopAccounts(
                    config: config,
                    requiresLogin: false,
                    ownsManagementTarget: { _ in true }
                )

                for request in requests {
                    let isPost = request.verb == "POST"
                    let body: Any? = isPost ? (request.path.hasSuffix("/install/cancel") ? ["attemptId": "download-id"] : [:]) : nil
                    let result = try await accounts.request(request.path, post: isPost, body: body)
                    switch request.path {
                    case "/v1/harness-installations/qodercn/install/cancel":
                        precondition((result as? [String: Any])?.isEmpty == true)
                    case "/v1/harness-installations/qodercn/install":
                        let dict = result as? [String: Any]
                        precondition(dict?["version"] as? String == "1.2.3", "Expected installed version")
                    case "/v1/harness-installations/qodercn/status":
                        let dict = result as? [String: Any]
                        precondition(dict?["qodercn"] as? Bool == true, "Expected qodercn installed")
                        precondition(dict?["canManage"] as? Bool == true, "Expected canManage=true")
                    case let p where p.hasPrefix("/v1/runtime-profiles?kind=qodercn"):
                        let list = result as? [[String: Any]]
                        precondition(list?.contains(where: { $0["profileId"] as? String == "qodercn" }) == true, "Expected qodercn profile for \(p)")
                    case "/v1/harness-installations/qodercn/configure":
                        let dict = result as? [String: Any]
                        precondition(dict?["status"] as? String == "started", "Expected login started")
                        let setup = dict?["setup"] as? [String: Any]
                        precondition(setup?["actionPending"] as? Bool == true, "Expected actionPending=true")
                    case "/v1/harness-installations/qodercn/setup":
                        let dict = result as? [String: Any]
                        precondition(dict?["installed"] as? Bool == true, "Expected setup installed=true")
                        precondition(dict?["actionPending"] as? Bool == true, "Expected setup actionPending=true")
                    case "/v1/harness-installations/qodercn/configure/cancel":
                        let dict = result as? [String: Any]
                        precondition(dict?["status"] as? String == "cancelled", "Expected login cancelled")
                        let setup = dict?["setup"] as? [String: Any]
                        precondition(setup?["actionPending"] as? Bool == false, "Expected actionPending=false")
                    default:
                        preconditionFailure("Unexpected request path: \(request.path)")
                    }
                }
                print("native qodercn bridge passed")
                exit(0)
            } catch {
                fputs("native qodercn bridge failed: \(error)\n", stderr)
                exit(1)
            }
        }
        app.run()
    }
}

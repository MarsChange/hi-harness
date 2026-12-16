# Runtime support

Compare the drivers selected in the hi harness build.

## Desktop choices

Codex can reuse a working local setup. The Pi driver connects to a compatible Pi CLI and needs an accessible model. OpenClaw requires a Gateway connection. For OpenCode, select **Set as runtime** to connect the default CLI on the Runtime host. A private single-owner desktop also reuses that user’s OpenCode sign-in and settings.

## Available actions

Driver selection makes a runtime available for configuration. Its live capabilities determine whether a particular session supports an action. Inspect them before relying on that action in an integration.

## Bundled drivers

| Driver      | What you provide                                                               | Reference module                      |
| ----------- | ------------------------------------------------------------------------------ | ------------------------------------- |
| Codex       | A working Codex setup and authentication for the intended account.             | `packages/harness-driver-codex`       |
| Pi          | A compatible Pi CLI on the service host and a reachable model.                 | `packages/harness-driver-pi`          |
| OpenClaw    | A reachable Gateway and the agent/profile binding required by the integration. | `packages/harness-driver-openclaw`    |
| OpenCode    | A compatible OpenCode CLI on the Runtime host or a configured endpoint.        | `packages/harness-driver-opencode`    |
| Antigravity | Antigravity CLI (`agy`) with a CLI sign-in or Gemini API key.                  | `packages/harness-driver-antigravity` |
| Claude Code | A host or managed `claude` CLI and Claude Code credentials on the host.        | `packages/harness-driver-claude-code` |
| Gemini CLI  | Gemini CLI (`gemini`) with a CLI sign-in or Gemini API key.                    | `packages/harness-driver-gemini`      |

The build selection is in `distributions/public/harness.build.json`. Check the active driver’s capability response for the session and runtime version you actually use.

## Antigravity and Gemini CLI credentials

In **Settings → Runtime**, an administrator can save a separate Gemini API key for each CLI. The Runtime checks the new key against the Gemini model catalog before replacing the previous key. If the check fails, the previous key stays in use. To verify a model response, send a message using that runtime.

Antigravity verifies keys in a temporary directory. Chats use the host’s permission rules and session history. Verifying or using a key leaves the host’s saved CLI sign-in method unchanged. Gemini CLI uses a separate settings and session directory while its key is active. For a custom catalog endpoint, set `GOOGLE_GEMINI_BASE_URL` for Antigravity or `GEMINI_API_BASE_URL` for Gemini CLI.

Saving, replacing, or clearing a key refreshes new connections for that CLI, including profiles with a custom executable path. Clearing the key restores the original CLI environment and leaves the other CLI unchanged. An existing CLI sign-in can work without a saved key. Settings shows an unverified sign-in when it cannot confirm that login.

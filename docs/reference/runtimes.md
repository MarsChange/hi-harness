# Runtime support

hi harness 1.2.0 supports seven Harnesses. Development builds from `main` also add Gemini CLI and Qwen Code (`qwen`). Once configured, any of them can power Main Chat.

![Codex, Claude Code, OpenCode, OpenClaw, Pi, Antigravity, and DeepSeek Harness.](../assets/readme/hero-en.webp)

## Desktop choices

Open **Settings → Runtime**, choose an available runtime and click **Set as runtime**. For first-time setup, [check the installation, sign-in and model](../guides/runtime-model.md#pick-a-starting-point).

## Available actions

Driver selection makes a runtime available for configuration. Its live capabilities determine whether a particular session supports an action. Inspect them before relying on that action in an integration.

## Bundled drivers

| Driver           | What you provide                                                               | Reference module                      |
| ---------------- | ------------------------------------------------------------------------------ | ------------------------------------- |
| Codex            | An existing Codex installation signed in to the intended account.              | `packages/harness-driver-codex`       |
| Claude Code      | The `claude` CLI with an active sign-in or API credentials.                    | `packages/harness-driver-claude-code` |
| OpenCode         | A compatible OpenCode 1.x CLI or a configured HTTP endpoint.                   | `packages/harness-driver-opencode`    |
| OpenClaw         | A reachable Gateway and the agent/profile binding required by the integration. | `packages/harness-driver-openclaw`    |
| Pi               | A compatible Pi CLI on the service host and a reachable model.                 | `packages/harness-driver-pi`          |
| Antigravity      | The Antigravity CLI (`agy`) and an authenticated CLI session.                  | `packages/harness-driver-antigravity` |
| DeepSeek Harness | The `dsh` CLI with a model provider and credentials configured.                | `packages/harness-driver-dsh`         |
| Qwen Code        | The `qwen` CLI with an existing provider configuration or sign-in.             | `packages/harness-driver-qwen-code`   |

See the [v1.2.0 driver list](https://github.com/hi-harness/hi-harness/blob/v1.2.0/distributions/public/harness.build.json). For a custom build, check `distributions/public/harness.build.json` in your checkout.

## WorkBuddy

The WorkBuddy driver (`packages/harness-driver-workbuddy`) uses a compatible HTTP ACP CLI. The Runtime checks its managed installation, the WorkBuddy desktop bundle and commands on the host PATH. Discovery checks the protocol and Chinese sign-in method without starting login. If the CLI lacks the requested `auto` or `fullAccess` mode, the driver requires `default` and handles approval requests through the host. The driver checks the effective mode again before sending a prompt. If the CLI cannot confirm a mode change, the turn stops. Use a private, single-account Runtime with local management access. The CLI owns its sign-in and native sessions. See [Set up WorkBuddy](../guides/runtime-model.md#workbuddy).

## Antigravity and Gemini CLI credentials

**Development builds** from `main` add the Gemini CLI driver (`packages/harness-driver-gemini`) and support separate saved keys for Antigravity and Gemini CLI. They also add Qwen Code (`packages/harness-driver-qwen-code`) over ACP. In v1.2.0, Antigravity uses the existing CLI sign-in.

Qwen Code reuses the provider configuration in `~/.qwen/settings.json`, environment variables, or its interactive `/auth` setup.

In **Settings → Runtime**, an administrator can save a separate Gemini API key for each CLI. The Runtime checks the new key against the Gemini model catalog before replacing the previous key. If the check fails, the previous key stays in use. To verify a model response, send a message using that runtime.

Antigravity verifies keys in a temporary directory. Chats use the host’s permission rules and session history. Verifying or using a key leaves the host’s saved CLI sign-in method unchanged. Gemini CLI uses a separate settings and session directory while its key is active. For a custom catalog endpoint, set `GOOGLE_GEMINI_BASE_URL` for Antigravity or `GEMINI_API_BASE_URL` for Gemini CLI.

Saving, replacing, or clearing a key refreshes new connections for that CLI, including profiles with a custom executable path. Clearing the key restores the original CLI environment and leaves the other CLI unchanged. An existing CLI sign-in can work without a saved key. Settings shows an unverified sign-in when it cannot confirm that login.

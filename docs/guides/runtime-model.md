# Choose a runtime and model

In **Settings → Runtime**, the current runtime is listed first, followed by runtimes ready to use and runtimes that need setup or are unavailable. Open a runtime row for its connection status and settings.

A runtime executes the agent and its tools. A model supplies its responses. Both need to be available before a chat can complete.

## Pick a starting point

| Your setup                        | First action                                                                       | Check                                     |
| --------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------- |
| You already use Codex on this Mac | Select Codex in the runtime settings and check the local installation and sign-in. | A model is available to the conversation. |
| You want to use Pi                | Select an available Pi CLI on the service host and add a reachable model.          | The configured model appears as a choice. |
| You use OpenClaw                  | Connect OpenClaw before choosing it for a conversation.                            | OpenClaw is available.                    |
| You use OpenCode                  | Select **Set as runtime** on the OpenCode row.                                     | The row shows **Current runtime**.        |

If a managed Codex CLI download is interrupted, restart the Runtime and open Codex in Harnesses to download it again. The Runtime cleans up abandoned downloads on the service host. Another running installer can finish its download.

During initial setup, hi harness checks whether the Claude Code profile can start on the Runtime host, including profiles with a custom command. If no working CLI is available, a host administrator can select **Install** during setup or in **Settings → Runtime**. The Runtime installs and checks a private copy without changing the system `PATH`.

Claude Code uses the host’s existing sign-in and settings. If you need to sign in, run the command shown in the Claude Code details on the Runtime host, then select **Check again**. Choose **Set as runtime** when the profile is ready.

In chat, type `@` to browse conversations from a reference source. If the Codex CLI is missing or its reader cannot start, select **Open runtime settings** in the Codex group to check the installation. After correcting the problem, reopen the menu to try again.

In **Settings → Runtime**, select **Set as runtime** next to OpenCode. hi harness checks the connection before switching. Open the row for version details. If the Runtime host has several installations, hi harness tries the first working `opencode` on its `PATH` before `opencode2` or a managed installation. OpenCode 1.x uses HTTP and 2.x uses ACP.

If the host has no working OpenCode CLI, select **Install** to install the latest stable 2.x release, then **Set as runtime**. This leaves existing installations in place.

On a private, single-owner desktop Runtime, OpenCode uses the sign-in and settings of the operating system user running the service. Shared or public services keep separate OpenCode data for each account and agent. An explicitly configured OpenCode home still applies. For OpenCode 2.x, an administrator can copy the command from **OpenCode sign-in**, run it on the Runtime host if needed, then select **Refresh sign-in status**.

The model picker shows the reasoning levels reported for each model. In Main and sidechats, **More sessions** can quote OpenCode history. Use the history sidechat picker to continue a native session.

When you switch models within an active OpenCode 2.x session, hi harness saves your selection after OpenCode confirms the switch. If OpenCode rejects the switch, the previous selection stays in place. If a turn is still running, wait for it to finish and try again.

OpenCode 2.x loads recent history first and fetches older messages as you page back. When you quote a chat, hi harness uses the messages you saw in hi harness. If you started the session in the OpenCode terminal and continued it here, the quote combines the terminal history with the messages saved here. History references preserve user-authored text, including literal XML tags.

Model usage includes cache reads and writes in input tokens and reasoning in output tokens. The cache hit rate is available when OpenCode reports cache reads.

## Add a custom model

Open model settings and choose **Add model**. Enter the provider’s base URL, protocol, and exact model identifier. Use the credentials issued for that provider if required. Give the entry a recognizable display name. In the example below the display name is **Release assistant** and the model identifier is **release-assistant**. The example domain is illustrative.

![Custom models shows Release assistant, its model ID, Chat Completions protocol and a sample provider address.](../assets/model/example.png)

_Check the model ID and protocol on the saved row. A saved row alone does not test connectivity._

## Verify the selection

In **Settings → Runtime → Antigravity**, you can use the existing CLI sign-in or enter a Gemini API key and choose **Verify and save**. The Runtime checks access to the model catalog without sending a chat message. If verification fails, the previous key stays in use.

If the Runtime cannot read a saved Antigravity or Gemini CLI key, it keeps the file and falls back to the CLI’s usual sign-in method. An administrator can choose **Reset saved key** in that CLI’s settings to remove the unreadable copy, then enter a new key.

The model picker keeps the reasoning levels and execution IDs reported by Antigravity. With an API key, hi harness adds chat models from the Gemini API only when the installed CLI accepts their IDs in a temporary session. If a page fails to load, the picker keeps the CLI models and any models it has already loaded. It retries the catalog on the next refresh.

Claude Code lists the models returned by the connected CLI on the Runtime Service host. It preserves its own local permission settings by default unless you choose an explicit session permission mode.

If Models reports an unavailable assistant, check the connection or choose another assistant there. Closing Settings dismisses the warning from the chat view.

Select the model for the conversation. In the main chat, send “Reply with the word ready.” After a reply, continue to [Track your first goal](first-goal.md). If it stalls, check [My assistant does not reply](../troubleshooting/no-reply.md) before changing connector permissions.

In an OpenCode 1.x side chat, select another available model to use it from the next message. The conversation keeps its native session and earlier messages, including after a Runtime Service restart.

To start a side chat with Pi, add a usable model under **Settings → Runtime → Pi**. Pi appears in New chat once a model is available.

A new side chat initially uses the beginning of your first message as its title. As soon as that message is saved, the harness that opened the chat makes one background attempt to name it in the language of your request. The title can appear while the first turn is waiting for approval.

Under **Settings → Models → Side chat title model**, you can pick a lightweight model. Leave the setting at its default to use the first turn’s model. If the opening harness cannot use the selected model or generation fails, the chat keeps its temporary title. In the default distribution, Codex, Pi, and OpenCode 2.x support background title generation. DeepSeek Harness (DSH), Antigravity, Claude Code, and OpenCode 1.x keep the temporary title. You can rename the chat at any time. A generated title never replaces a name you set.

## Antigravity permissions

Saving or clearing an API key keeps your existing Antigravity side chats and host settings. The installed CLI enforces the rules in `~/.gemini/antigravity-cli/settings.json`. If you rely on these rules, use a recent CLI. Version 1.5.26 can ignore deny rules in ACP sessions. New installations through hi harness use 1.5.31.

Choose a permission mode from the chat menu.

- **Request approval** is the default. You decide which requests to approve.
- **Accept edits** lets Antigravity edit files in the workspace automatically. Other actions, including commands, keep their approval rules.
- **Full access** requires confirmation. hi harness approves native requests that offer a one-time approval, even when the CLI lacks Auto mode.

The host still controls file and network access. hi harness tools keep their own authorization checks, and background tasks that explicitly require approval still ask.

## Check background usage

Open **Model usage → Background quota** in Settings to see the current cycle's usage, quota, and next reset. Use the refresh button to check immediately, or expand the usage breakdown for the remaining tokens and source totals. Save changes to the daily quota or reset time with **Save budget**. Changes to **Background savings prompts** take effect immediately. The quota applies to automatic background work across assistants on the same local account.

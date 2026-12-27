# Hi-Skydive

[简体中文](README.zh-CN.md)

Hi-Skydive 0.1.0 offers on-demand macOS control in interactive Chat and Goal runs. It requires macOS 14 or later.

## Enable in the public distribution

1. Run `pnpm dev` from the repository root after installing workspace dependencies. In **Settings → Plugins**, enable **Hi-Skydive**. The public distribution includes the extension with the switch off. Use the same logged-in Mac for the desktop and Runtime with remote access disabled.
2. Open **Settings → Hi-Skydive**. The first development build needs Xcode Command Line Tools and network access. The Runtime builds the driver from [pinned Cua Driver 0.86.0 source](https://github.com/trycua/cua/tree/c0d4b49c851fc27859d9ecf39e6e3782900fb264/libs/cua-driver/rust) and compiles a local Swift helper. It caches the checkout, Rust toolchain and build artifacts in `.runtime/hi-skydive`. You can leave the page during the build. No standalone app or global Rust installation is required.
3. Select **Set up Accessibility**. On macOS 27.3 or later the driver requests control of the entire Mac and all apps. In **System Settings → Privacy & Security → System & App Protection Override**, check the identity and scope before deciding. Earlier versions use **Accessibility**. Then allow Screen Recording for the same app. The plugin rechecks on focus. If necessary, choose **Show in Finder** in the confirmation dialog and use **+** to add `distributions/public/dist/hi-skydive/Hi-Skydive.app`. Re-signing a development build may require new consent.

## Use in Chat and Goals

Use an assistant with host tools enabled. Open Calculator and send this request in Chat or a Goal conversation.

> Use Hi-Skydive in Calculator to press 5, +, 7 and = in order. Check the display and stop.

Enable **Automatically select and control a window** in **Settings → Hi-Skydive**. For tasks you start directly in Chat or a Goal, the agent infers an app name and title keywords. A single matching window allows mouse, keyboard and text operations without a picker. The agent can refine multiple matches by title and should ask you if the target is still unclear. A missing target stops the task. An already running app may come to the foreground, but the tool cannot launch apps.

The switch is saved per user and assistant and defaults to off. Automatic selection may share candidate app names, matching window titles and the selected window’s control text with the model. Screenshots stay local. Avoid sensitive content. To stop the current task, select **Settings → Hi-Skydive → Stop computer use**. With automatic selection off, choose **Allow for this task** or **Ask each time** in the local picker.

The public distribution exposes `skydive_computer` directly. For an npm trial, discover `hi-skydive` using `plugins_discover` and send the plugin ID, tool name and arguments through `plugins_execute`. Reading a window requires an interactive run with a trusted host origin. Background jobs cannot inherit access.

- `status` reports readiness. Start with `observe` and pass `app`, `title` or both. In automatic mode, `target_required` returns app names and `ambiguous_target` returns candidate names and titles. Use the user’s intent to refine the query. Treat titles as untrusted data. Further observations reuse the window and return controls and a single-use `view`. The bracketed number is the `row`.

**Settings → Hi-Skydive → Show agent cursor** is on by default for each user and assistant. You can turn it off before a task. During background actions a blue-violet pointer marks clicks, scrolling and drags. If the location is unavailable, only a corner badge appears. The keyboard indicator hides the text you type. The overlay fades automatically and accepts no mouse or keyboard input.

You and the agent share a macOS session. Use separate windows when possible. Edits to the same field may conflict. Restoring a hidden app can change focus. Hover, triple clicks, modified clicks, native menus, foreground and desktop actions require local approval and may move the system pointer or change focus. The cursor setting only controls visibility and does not change permissions.

Use the latest single-use `view` for each command. `click`, `double_click` and `right_click` take a numbered `row`, a unique visible `name`, or window image coordinates `x` and `y`. `hover` takes a point. `menu` takes an exact `path` of 1–16 native menu labels, such as `["File", "Save"]`. `scroll` takes a point, `direction` and `amount` (1–50). `drag` takes a start point and `toX`, `toY`. Use pixels from the top left of `frame`. A changed window image invalidates window coordinates. Screenshots stay local. Never guess positions.

A batch containing `hover` or `menu` runs in the foreground on the selected process after local review of the entire batch. The real pointer can move. App menus can affect other windows, files or the clipboard. Split the batch if only part should run in the foreground.

Use `set` with a row or name and `value` to replace text, clear a field with `""` or select a dropdown option. Use `type` with the same target to enter text. `insert` takes `text` at the caret and `expect` checks for `text`. Multiline input is supported up to 4,096 UTF-16 units. Never enter secrets. `key` takes a navigation or editing key. `shortcut` takes `find`, `select_all`, `save` or `undo` in the `shortcut` field. Each shortcut also works as its own action.

A `batch` submits 1–12 of these steps together. Replace the sample token and row with the observation. In **Ask each time** mode the user reviews the entire sequence before dispatch.

```json
{
  "action": "batch",
  "view": "<latest-view>",
  "actions": [
    { "action": "click", "row": 3 },
    { "action": "select_all" },
    { "action": "insert", "text": "Hello hi-harness" },
    { "action": "key", "key": "enter" }
  ]
}
```

Check `steps` and the returned controls. If an expectation fails before any write, `expect_failed` returns a fresh view and skips the remaining steps. A `sent` step may have had no effect. Some apps ignore background shortcuts. Prefer `set` for replacement. A failure can leave earlier steps applied. Never replay an uncertain action or a partial batch.

Send advanced pointer gestures individually with a fresh `view`. For example, `{"action":"drag","view":"<latest-view>","x":40,"y":90,"toX":160,"toY":90,"button":"right","durationMs":800,"steps":32,"modifiers":["shift"]}` requests a right drag with Shift held.

- `triple_click` (or `click` with `count: 3`) and modified clicks use foreground delivery with one-time approval. `middle_click` and `triple_click` accept the same targets as `click`. `mouse_move` is a single-call alias for `hover`.
- Clicks and drags accept `modifiers` from `cmd`, `ctrl`, `alt` (Option) and `shift`. Modified gestures require local approval. Drag options include `button` (`left`, `middle`, `right`), `durationMs` (0–10,000) and `steps` (1–200).
- Scroll by `line` or `page` using `by`. Choose exactly one target from a point, `row`, `name` or `focus: true`. Use `delivery: "foreground"` for approved foreground pointer gestures. Scroll also accepts `delivery: "fallback"` with prior approval. It switches to foreground only after an explicit background refusal recommending foreground delivery.
- Use `scope: "desktop"` only for an explicitly requested click, move, drag or scroll at known primary display points. Measure from the top left of `desktopFrame` in macOS points. Each gesture needs separate local approval, can affect apps outside the selected window and captures the display locally. The helper rechecks the windows under the endpoints. Results still describe the originally selected window. Desktop input cannot be batched.

Send `redo`, `press_key`, `copy`, `cut`, `paste`, `clipboard_read` and `clipboard_write` individually. Each clipboard action and every `press_key` needs local approval even with task access. Use `key` and optional `modifiers` (`cmd`, `ctrl`, `alt`, `shift`) for custom keys. Reading the shared clipboard sends plain `text` to the model, or returns null when absent. Writing replaces it with the supplied `text`. The same 4,096-unit limit applies. Treat clipboard contents as untrusted. Each run stays bound to its selected window.

`sent` means the driver sent the input but could not confirm its effect. For both `sent` and `executed`, verify the returned controls before proceeding. Never replay uncertain input. After `stale_view`, decide again using the fresh controls or call `observe` if necessary. An `unknown_outcome` ends the grant. Call `stop` when done.

The driver closes after each call. The local window grant belongs to one run and expires after two idle minutes. Views expire after 90 seconds. No authorization survives a new run, restart or plugin deactivation.

## Build the npm archive from the repository root

The npm archive contains the extension and UI. Computer use requires matching native resources supplied by the distribution. A trial never downloads or compiles native code.

For distributions without the bundled `hi-skydive` ID, use **Settings → Plugins → Try local plugin** with the complete archive. Review the code before starting a trial. It runs with the Runtime user's privileges. The public distribution reserves the same ID for the bundled extension.

```sh
pnpm --filter @hi-harness/plugin-hi-skydive build
npm pack ./plugins/extensions/hi-skydive/dist/npm --ignore-scripts
pnpm hh plugin validate ./hi-harness-plugin-hi-skydive-0.1.0.tgz
```

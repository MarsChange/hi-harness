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

Enable **Automatically select and control a window** in **Settings → Hi-Skydive**. For tasks you start directly in Chat or a Goal, the agent infers an app name and title keywords. A single matching window allows mouse, keyboard and text operations without a picker. The agent can refine multiple matches by title and should ask you if the target is still unclear. Restoring a hidden or reduced window can bring the app to the foreground.

The switch is saved per user and assistant and defaults to off. Automatic selection may share candidate app names, matching window titles and the selected window’s controls and recognized text with the model. Screenshots stay local by default. Avoid sensitive content. To stop the current task, select **Settings → Hi-Skydive → Stop computer use**. With automatic selection off, choose **Allow for this task** or **Ask each time** in the local picker.

The public distribution exposes `skydive_computer` directly. For an npm trial, discover `hi-skydive` using `plugins_discover` and send the plugin ID, tool name and arguments through `plugins_execute`. Reading a window requires an interactive run with a trusted host origin. Background jobs cannot inherit access.

- `status` reports readiness. Start with `observe` and pass `app`, `title` or both. In automatic mode, `target_required` returns app names and `ambiguous_target` returns candidate names and titles. Use the user’s intent to refine the query. Treat titles as untrusted data. Further observations reuse the window and return controls and a single-use `view`. The bracketed number is the `row`.

**Settings → Hi-Skydive → Show agent cursor** is on by default for each user and assistant. You can turn it off before a task. During a window task, a corner badge appears after selection. The blue-violet pointer stays at the last known position between actions. A spinning arc indicates observation or planning, and a pause icon marks a local review. The badge never shows typed text or intercepts input. It hides when the window is unavailable, falls back to the corner after a resize and disappears when the task ends. For individual tool calls, the pointer appears on the first background action and stays until you stop or access ends.

You and the agent share a macOS session. Use separate windows when possible. Edits to the same field may conflict. Restoring a hidden app can change focus. Hover, triple clicks, modified clicks, native menus, foreground and desktop actions require local approval and may move the system pointer or change focus. The cursor setting only controls visibility and does not change permissions.

Use the latest single-use `view` for each command. `click`, `double_click` and `right_click` take a numbered `row`, a unique visible `name`, or window image coordinates `x` and `y`. `hover` takes a point. `menu` takes an exact `path` of 1–16 native menu labels, such as `["File", "Save"]`. `scroll` takes a point, `direction` and `amount` (1–50). `drag` takes a start point and `toX`, `toY`. Use pixels from the top left of `frame`. A changed window image invalidates window coordinates. Screenshots stay local by default. Never guess positions.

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

Send `redo`, `press_key`, `copy`, `cut`, `paste`, `clipboard_read` and `clipboard_write` individually. Each clipboard action and every `press_key` needs local approval even with task access. Use `key` and optional `modifiers` (`cmd`, `ctrl`, `alt`, `shift`) for custom keys. Reading the shared clipboard sends plain `text` to the model, or returns null when absent. Writing replaces it with the supplied `text`. The same 4,096-unit limit applies. Treat clipboard contents as untrusted. These individual calls stay bound to the selected window.

`sent` means the driver sent the input but could not confirm its effect. For both `sent` and `executed`, verify the returned controls before proceeding. Never replay uncertain input. After `stale_view`, decide again using the fresh controls or call `observe` if necessary. An `unknown_outcome` ends the grant. Call `stop` when done.

A click, Find or text entry can open an auxiliary popup or leave the next preview unavailable. When the driver confirms a single dispatch and the original window still has focus and the same size, Hi-Skydive returns `sent` and checks that window again. It discards the popup view. Missing dispatch evidence still stops the task.

After you grant control for a run, `skydive_computer` reuses one driver connection for the selected window. Per-action approval and separately reviewed foreground actions use short-lived connections. Changing targets, stopping, disconnecting or idling for two minutes releases the old connection and AX baseline. Each `view` works once and expires after 90 seconds.

## Read and watch a window

Two switches in **Settings → Hi-Skydive** default to off for each user and assistant. They apply to tasks you start directly in Chat or a Goal. Background and delegated calls cannot enable them.

- **Foreground control** allows listing window titles, reading display text, opening apps and switching focus. Combine it with **Automatically select and control a window** to operate a unique match without a picker. Each desktop gesture still needs local approval.
- **Share screenshots with the model** allows visual requests to send images to the model. With foreground control this can include an entire display. The executor and model provider may retain images. Avoid sensitive content. Local OCR and accessibility controls work with sharing off. Watches always process images locally.

Describe a multi-step task in one Mac app directly in Chat or a Goal. For example, ask “Open Calculator and click 5, +, 7 and =. Check the result.” The bundled `skydive_computer` tool guides the assistant to choose `task` before its first observation. Enable **Foreground control** and **Share screenshots with the model** and select an image-capable account, custom or native Codex model. Check `taskAvailable` in `status` for a configured route. The provider still needs to accept images. Automatic window selection is optional. Local approvals and Stop still apply.

```json
{
  "action": "task",
  "app": "Calculator",
  "open": true,
  "goal": "Click 5, +, 7 and =. Check that the display reads 12."
}
```

If the assistant starts with `open_app`, `focus_window` or `restore_window`, the plugin checks the current human message. It can promote a matching English or Chinese launch request that names the app and asks for another operation. Launch-only requests, read-only observations, background runs and delegated calls never start a task automatically. Individual steps remain available when the model route is unavailable.

The loop starts in the selected window and chooses evidence for each decision. One uniquely named, actionable control matching the goal can be enough to start with AX text and skip the high-resolution capture and OCR. The loop can type a single line into a named editable field when AX confirms its focus again before input. The model can ask for an image. Ambiguous targets, insufficient controls and completion reviews use a full window image, controls and OCR text. For small targets a grounding call receives only a crop from that same frame, local OCR and a target description. If the view changes before input, the loop observes again and makes a new decision.

With automatic selection, foreground control and image sharing enabled, an interactive `task` can follow a single transient panel opened by a search or click. It must belong to the same process, fit inside the original window and leave that window focused. For a menu at the same window level, the action receipt must also identify the newly visible window and accessibility must confirm it is nonstandard. Manual selection, standalone inspection and watches stay on the selected window.

The driver captures both windows separately and combines them locally for the model and OCR. Before clicking or scrolling it rechecks ownership, geometry, controls and the target image. A redraw behind a stable panel restricts actions to the panel. If the parent still has focus, the task skips keyboard input and checks the panel again before a new decision. A forbidden gesture or a click outside a restricted panel stops the task with `panel_restricted`. If a click replaces the menu with a newly focused, untitled picker, the picker must overlap the menu and the original window must remain the app’s main window. The task can click or scroll inside the picker or press Escape to dismiss it. After the panel closes, verify the field value in the original window. Closing a menu alone does not confirm the change.

With these settings enabled, a user-initiated `task` naming an app can also follow a single new standard window opened by its action. For example, select a search suggestion, inspect the results in a new window, then close it to continue in the original window. The driver checks the action receipt, process, window inventory and accessibility focus. Each switch starts a fresh observation and invalidates prior rows and coordinates. Closing a window can return only to its verified predecessor. Multiple new windows, a process change or a missing receipt stop the task without replaying input.

If a single accessibility press returns an uncertain result, the task can continue without clicking again. The driver must record the original window and a later window change. The new inventory, stable geometry, focus and native input checks must agree on one new standard window or a return to the verified parent. The raw click can still show `dispatch: "unknown"`. The optional `lastClick.recovered` field records `window_opened`, `window_returned` or `context_menu`. Verify the task result in the fresh view.

For example, right-click a row and choose Inspect. A native context menu can extend beyond the window. When its popup matches a single menu in the original window’s accessibility tree, the task can select an enabled menu item by row or press Escape. It checks the menu and its items again before acting. A changed or ambiguous menu stops the task. Review compares the original list item label, when uniquely identified, and the selected menu command with the latest window. Menu dismissal alone cannot confirm success.

An explicit bundle identifier takes priority over display names. When a host app and its embedded helper match the same name, the driver keeps the host. Independent same-name apps still require disambiguation.

If the new window keeps redrawing, the driver compares the header and target pixels before and after recognition and again before input. It can click a verified control or unique high-confidence label. A repeated label requires an explicit point at its center and a unique adjacent caption in the same column. Both labels must have high confidence and the entire checked region must be stable. Other actions wait for a stable view.

For review only, the task keeps up to four short pre-click text excerpts in memory. It keeps the newest excerpt and gives priority to clicks that changed windows. For AX clicks, the reviewer can match the original role and label (quoted title or parenthesized description) and nearby labels to the current view. Excerpts omit field values, action metadata, images, coordinates and control IDs. A click receipt alone cannot confirm success.

Choose the window observation to fit the next action. Omitting `mode` preserves the existing `observe` behavior.

- `{"action":"observe","app":"Calculator","mode":"ax"}` reads accessibility controls without taking a screenshot. The first result has `ax.change: "full"`. Subsequent reads can return `diff` with replacement lines prefixed by `~`, or `no_change` with empty `controls`. Always use the newest `view`. Target `click`, `type` or `set` by row or unique name. The driver rechecks the window and control before input. Renumbering or a lost baseline triggers a full read. Pass `"disableDiffing":true` to request one explicitly. Switch to combined observation on `ax.partial` or `ax_unavailable`.
- `{"action":"observe","mode":"screenshot"}` requires image sharing and a tool that can return images. It skips OCR and returns the image and coordinate mapping without controls. Use mapped window coordinates only when `vision.aligned` is true.
- `{"action":"observe","mode":"combined"}` is equivalent to `vision:true`. It returns controls, local OCR and available targeting information, with an image when sharing is allowed. Omit `vision` when specifying `mode`. After visual observation the next AX read starts a new baseline.

For example, document content can precede the toolbar in the accessibility tree. Hi-Skydive keeps the window controls returned by the driver and their original row numbers, so you can target a trailing button by name or row even after 8,000 characters. The system can still return a partial tree. Long windows can use more input tokens on the first read. Subsequent reads can reuse incremental updates.

Window tasks use native AX roles, labels and placeholders to find controls, including search fields. A task can click a complete, uniquely identified control in a partial tree after the driver rechecks its row, parent and bounds in the same window. If a click only moves focus, the AX tree may stay unchanged. The task can type after verifying that the intended field still has focus. It will not retry an unconfirmed input on the unchanged row. A standalone partial AX observation still requires a new observation before input. For duplicate list items, explicit parent relationships and child text can identify the enclosing row. An incomplete list or ambiguous grouping requires a visual check.

If a window changes during capture, the task can inspect the image and review a result. It must get a fresh view before acting. After an aligned capture, a single click on a named control or a high-confidence OCR label that can be uniquely identified as described above can survive an unrelated redraw. The driver checks the controls, window header and pixels around the target locally. For a list row it checks the entire column. A task retries one overlapping redraw during capture. A restored window must retain its identity and dimensions before a local click check. Other coordinates and keyboard actions still require a full match.

A failed task can include the operation `stage` and underlying `cause`. For example, `stage: "restore"` with `cause: "disconnected"` means the connection closed during window recovery. `lastDispatch: "unattempted"` refers only to the last operation.

On native Codex routes that offer `VisualInference.withSession`, fast decisions in one `task` share a temporary conversation. After an initial control list, the model can receive just changed rows and current focus. For example, clicking Search can move focus without changing any row text. The driver still checks actions against the full current state. Returning from an image to AX starts a fresh baseline. Crop localization and completion review each use independent calls. The session ends with the task. Other routes continue to use independent requests.

When the model reports token usage, `usage.tokens` totals the reported input and output tokens for the task. This count does not stop the task. The model's context window still applies to each request.

The result includes `route` and `decisions` counts for accessibility, vision, crops, slow reviews and recovery. A skipped action can be reconsidered after a fresh observation. Uncertain dispatch stops the task. Only `completed` indicates that the model verified the goal. A `sent` receipt confirms dispatch alone. Stop on `paused`, `failed`, `cancelled` or `max_steps`. Never replay possibly committed input. Task exit releases the window grant.

To open an app, call `skydive_computer` with `{"action":"open_app","app":"Chrome"}`. Use the app name, localized name or bundle ID. For a running app, use `focus_window` to switch windows or `restore_window` to restore a minimized window. You can also use `observe` with `open: true`. Launching a new app requires local approval unless both automatic selection and foreground control are enabled.

With **Foreground control**, `list_apps` lists running apps by default. Use `{"action":"list_apps","app":"日历"}` to look up Calendar by its localized name, even when the app is closed. You can also search by application name or bundle ID. Search results are hints only. Searching never launches an app.

`{"action":"list_windows","app":"Chrome"}` includes identifiable minimized windows and windows on other Spaces. It reports focus, main window, minimization and readiness. Omit `app` to list visible windows only. Listing leaves focus and permissions unchanged.

With automatic selection enabled, a requested title takes precedence. Navigation requires an exact title. Without a title, the agent prefers the target app’s focused window, then its main window, then a single standard window. If only multiple Core Graphics windows are available, explicit open or focus can reactivate the same process and check AX again. Unresolved document choices return `ambiguous_target`. Hi-Skydive attempts to restore the target from a hidden app, the Dock, Stage Manager or another Space. It waits for the same window’s position and dimensions to stabilize before reading. This may change focus or switch Spaces. If the window is replaced or remains a thumbnail, input stops. Switching targets invalidates the old `view`.

Use `{"action":"observe","scope":"desktop"}` to read the display containing the foreground window and get the `displays` list. Use `switch_display` with a `displayId` to inspect another screen. Desktop gestures are limited to the primary display. Specify `scope: "desktop"` and use system points from the top left within `displayWidth` and `displayHeight`. Target an app window for input on other displays. Never guess Dock coordinates.

`driver: "available"` means that the local driver and macOS permissions are ready. `taskAvailable` reports whether the plugin can run its own visual loop. `imageAvailable` reports whether the current tool can return an image. Check `taskUnavailableReason` or `imageUnavailableReason` when the corresponding flag is false. With screenshot sharing enabled, Antigravity can receive a separate MCP image when the ACP session advertises image input. Without a separate visual loop, the chat model can call `open_app`, `observe` and input actions one step at a time. Accessibility controls and local OCR text remain usable without an image channel.

During a Space switch, Hi-Skydive briefly retries empty reads on the same process and window. If Stage Manager shrinks an automatically selected window, the driver can try to restore it once per task observation or input call. A restored observation starts with a fresh capture. Before dispatching a pending action, the driver rechecks the bundle, process, window, controls and any required image. If initial navigation returns `window_not_ready`, check the target with `list_apps` or `list_windows` in the same run. Stop on cancellation, takeover or uncertain input delivery.

Check `imageAvailable` in `status` for current image support. Request an image using `skydive_inspect` with `image: true`. With a `region`, only the crop is sent. The `text` filter cannot be combined with image requests. Use visual coordinates only when `aligned: true`. Prefer a line’s `point`. To convert image pixels to window `frame` coordinates, add `mapping.left` and `mapping.top`, multiply by `scaleX` and `scaleY` respectively and round down.

In visual mode, ordinary window actions return fresh evidence. The `verifyEffect` flag asks the agent to check the result. Scroll within a long list and check the new contents. Observe again before deciding what to do after `stale_view`. Stop on `unknown_outcome` and never replay a send automatically.

A single click can activate its target once. After attempting an accessibility action, the driver checks the effect without sending a second pointer click. Native background left clicks omit the off-window primer. Chromium and Electron keep their compatibility path. Use `double_click` only for an intentional double click.

A single click can return `click`. A window task reports its latest click receipt in `lastClick`. Check `requestedCount`, `delivery` (`ax`, `pointer` or `unknown`), `dispatch` (`not_attempted`, `dispatched`, `verified` or `unknown`) and `requiresVerification`. A verified control effect still needs a separate goal check. Automatic tasks briefly compare window identity, geometry and focus. Optional `windowDelta` counts observed openings and closures. A menu that opens and disappears can pause the task with `transient_closed`. An uncertain AX action can report `ax_outcome_unknown`. If multiple new documents appear, `ambiguous_target` prevents an automatic switch. Inspect the result before deciding what to do next. Never replay a possibly completed click.

`vision: true` returns both controls and recognized text. During an active task, `skydive_inspect` reuses its window without another picker and replaces the single-use `view`. On a stable frame, use a line’s `point` with the latest `view` for a click. A separate inspection honors automatic selection and grants read-only access. Watches still require separate approval.

For example, when asked to message File Transfer, use `find` and `insert` to search, then `observe` with `vision: true`. Distinguish the search field, result list and conversation header. Click a unique result, check the header and composer, then enter and verify the draft. Submit only once at the user’s explicit request and check the message area. Stop for login, ambiguous recipients or uncertain delivery.

For a one-time read, ask “Read the build status in the upper half of my window.” The agent calls `skydive_inspect` and answers from local English and Chinese OCR. The tool accepts an optional `question`, `app`, `title`, literal `text` filter and `region`. The region uses fractions of the window measured from the upper left. For the top half, use `{"x":0,"y":0,"width":1,"height":0.5}`. Use `includeControls: true` for a separate accessibility reading of an unfiltered full window. OCR may misread text. Its boxes refer to the crop and cannot authorize a click.

For a watch, ask “Watch the build window for 20 minutes. Notify me once when Build failed appears.” The bundled `skydive_watch` accepts `{"action":"start","title":"Build","durationSeconds":1200,"text":"Build failed"}`. To watch for a significant visual change, replace the text field with `"change":true`. Each start or resume requires read-only approval on the Runtime Mac, even with automatic window selection enabled. A watch survives the run and the settings page. Pause or stop it in Chat, in **Settings → Hi-Skydive**, or on the Mac sharing panel. Resume in the originating conversation or settings before the original deadline.

The driver captures the whole window locally before cropping. By default screenshots stay on the Runtime Mac. The one-time read sends recognized text and any requested controls to the agent. Watch conditions and outcomes can appear in Chat and notifications. A match ends the watch. The bundled extension uses the `conversation:push` grant to request reviewed output via `ctx.conversations.notify` and to record Goal matches in their originating conversation. The request receipt confirms submission. Delivery follows the account’s output policy. A standalone npm trial supports inspection only alongside the existing computer tool.

- Use `list` in the originating conversation and send the returned `watchId` with `status`, `pause`, `resume`, or `stop`. Each user and agent can keep up to four running or paused watches for one second to eight hours. Pausing releases the window. Losing the window, locking the screen, sleeping, disabling the extension, or restarting the Runtime ends access. Start a new watch after an interruption.
- Literal text matching ignores case within a single line. By default, wait for a new appearance. Use `includeCurrent: true` to include already visible text. Both rules accept the same region as inspection. Visual change compares grayscale thumbnails. Animations may trigger a match and short flashes may be missed. Narrow the region when possible.
- Watches for the same user, agent and window share a preview. The plugin retains the last 24 watch records with rules, window identifiers, timestamps and receipts. It does not store screenshots or unrelated OCR text in watch history. Watches cannot send mouse or keyboard input.

## Build the npm archive from the repository root

The npm archive contains the extension and UI. Computer use requires matching native resources supplied by the distribution. A trial never downloads or compiles native code.

For distributions without the bundled `hi-skydive` ID, use **Settings → Plugins → Try local plugin** with the complete archive. Review the code before starting a trial. It runs with the Runtime user's privileges. The public distribution reserves the same ID for the bundled extension.

```sh
pnpm --filter @hi-harness/plugin-hi-skydive build
npm pack ./plugins/extensions/hi-skydive/dist/npm --ignore-scripts
pnpm hh plugin validate ./hi-harness-plugin-hi-skydive-0.1.0.tgz
```

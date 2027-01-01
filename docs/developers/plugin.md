# Build your first plugin

Start with the bundled debug tools extension. Its status endpoint lets you check the full path from registration to a running plugin without a model call or an external account.

## Three contracts to understand

| Contract     | What the plugin supplies                                                                            | What the host controls                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Manifest     | Stable `id`, `kind`, `version`, `contractVersion`, implementation level and requested capabilities. | Which plugin definitions are present in the distribution.                                                  |
| Registration | The definition and its factory, `create(context)`.                                                  | Grants, initial enablement and any writable storage collections. Declaring a capability does not grant it. |
| Runtime      | Registered handlers or tools. A plugin with background work supplies a lifecycle with `stop()`.     | The scoped context, cancellation and the lifetime of the instance.                                         |

## Install a trusted npm plugin without restarting

Set `HH_URL` and `HH_API_TOKEN` as described in [Run from source](source-dev.md). Use `HH_AGENT_ID` to select an assistant. The caller needs both plugin management and Runtime installation privileges (`manageHarnesses: true` for a provisioned account). On an owned desktop the device can authorize installation for the signed-in assistant.

Run `./hh install @example/clock@1.2.3` from the Runtime product directory, `hh.cmd install @example/clock@1.2.3` on Windows, or `pnpm hh install @example/clock@1.2.3` in a built checkout. You can also type `hh install @example/clock@1.2.3` or `install plugin @example/clock` directly into Main Chat. The example name is a placeholder. Use your own published package. Only an explicit command is handled locally, without asking a model to run a shell.

Main Chat shows a spinner under the command while the Runtime installs a plugin, checks for updates or applies them. The command and its result stay visible in chat. The Runtime excludes both from later model input. In **Settings → Plugins**, the Install or Update button shows progress while the operation runs.

**Install only packages you trust.** The Runtime uses the public npm registry with install scripts disabled. The extension and its dependencies run as Node code with the Runtime's OS privileges. SDK grants do not sandbox that code. File paths, URLs, aliases and version ranges are rejected.

For TypeScript plugins, install `@hi-harness/plugin-sdk` with npm. Wrap the default export below in `defineExtension({ ... })` from that package to type-check the manifest and get completion on `ctx`. For a channel, use `defineChannel`. A UI can import `PluginUiModule` with `import type` from `@hi-harness/plugin-sdk/browser`. Plain JavaScript plugins can export the same object directly.

Include the following `package.json` and compiled `index.js` in the npm archive. For a named export, set `hhPlugin.export`. Entries are package-relative JavaScript files.

**Keep `manifest.version` identical to the `version` in `package.json`.** The npm loader checks the exported value before activation, even if the plugin computes it at runtime. A mismatch blocks installation or replacement. Rebuild the entry after bumping the version. If a development directory specifies a package version, its exported manifest must match that version too.

```json
{
  "name": "@example/clock",
  "version": "1.2.3",
  "type": "module",
  "hhPlugin": { "kind": "extension", "entry": "index.js", "runtimeApi": "^1.0.0" }
}
```

```js
export default {
  manifest: {
    id: 'example-clock',
    kind: 'extension',
    version: '1.2.3',
    contractVersion: 1,
    implementation: 'implemented',
    capabilities: ['tools:register'],
  },
  async create(ctx) {
    ctx.tools.register(
      {
        name: 'utc_now',
        description: 'Read the current UTC time',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
      async () => ({ utc: new Date().toISOString() }),
    );
  },
};
```

After installation, ask the assistant to use the clock. Even existing sessions can use `plugins_discover` and `plugins_execute` with `pluginId: "example-clock"`, `name: "utc_now"` and `arguments: {}`. The basic extension grants are `tools:register`, `http:register`, `prompt:transform`, `storage:read` and `storage:write` for private plugin data. You can also install channel plugins. Other plugin kinds still use distribution packaging.

The first unpinned install resolves the latest version. The Runtime restores the installed version on restart. If the first activation fails, the Runtime removes the staged files. Installing the same package again reuses the installed version and enables it for the selected assistant. To switch versions, run `hh install @example/clock@1.2.3` with the exact version you want. The Runtime keeps the configuration and activates the requested version before replacing the installed copy. If activation fails while switching a disabled plugin, the old version and its disabled state survive the failure and a Runtime restart. Conflicting plugin IDs and downgrades of the plugin’s private data schema are rejected.

In **Settings → Plugins**, select **Install plugin** (+) in the title bar to install an npm package, or **Try local plugin** (folder) to test a local build. These actions stay visible as you scroll. To update an installed plugin, choose **Update** in its row.

When the package requests additional permissions, the dialog lists the exact package version and permissions. Select **Grant & install** or **Grant & update** to approve that version, or cancel to leave the plugin as it was. Updating a disabled plugin keeps it disabled.

When you edit settings or enable or disable an npm plugin or a local trial, the desktop targets the instance you selected. If another client replaces it, revokes a permission or restarts the Runtime, reopen the current plugin before trying again. A draft from the old instance cannot overwrite the replacement’s configuration.

### Runtime compatibility

`hhPlugin.runtimeApi` is an optional npm SemVer range. The current Runtime plugin API is `1.2.0`. Choose the range for the host APIs your plugin uses. The desktop release, npm SDK version and plugin's own version are independent. Packages that omit the field keep their existing behavior.

Plugins that call device executors require Runtime API `^1.2.0` and `devices:invoke` in both package permissions and manifest capabilities. During activation, `context.devices?.list()` lists online devices for this account and agent whose adapter matches the plugin ID. Pass the returned ID to `context.devices.invoke(id, action, signal)`. Rediscover IDs after reconnecting. Observe the outcome after a timeout before repeating an action.

Use `list({ includePaired: true })` to also show the owner's paired Android and iOS devices without a matching connection. These entries have `connected: false` and a display-only ID. When available, `online` reports the phone's connection to the Runtime. A connected executor can answer a read-only `status` request without reserving the device.

With `hi-cua` 1.4.0 and updated Android or iOS Simulator adapters, send `{ type: 'observe' }` to read the current screen or `{ type: 'windows' }` for metadata only. The frame or window entry supplies the actual `appId`, `windowId`, `width` and `height`. Use those IDs for input. After a handoff, read the screen again before sending input to the new app. For a targeted observation, include both IDs as before. Mac requires a window target.

If `open` times out, inspect `foregroundAppId` and `windows`. Send `{ type: 'key', key: 'home' }` without a window target on mobile. Android also accepts `back` and `recents`. Opening `com.hiharness.mobile` can return the user to hi harness. Its UI cannot be observed or controlled. The iOS Simulator enforces its configured app allowlist, including for the Home Screen.

The `hi-cua` adapters accept `double_click` and `long_press` at `x`, `y`, and `swipe` and `drag` between two points in the observed window. For example, an upward swipe uses `{ type: 'swipe', appId, windowId, fromX: 100, fromY: 300, toX: 100, toY: 80 }`. Use logical coordinates from the top left. On Mac this scrolls down in the background. The plugin sends each action in a sequence separately and checks the result before continuing.

For registry installs and updates the Runtime checks the release metadata before downloading the archive, then checks the installed package before importing its JavaScript. An incompatible candidate leaves the installed version, configuration and enablement in place. An incompatible first install leaves the plugin uninstalled. `hh update --check` reports `incompatible_runtime` with the required range and the host API version. An invalid range is rejected.

### Troubleshoot installation and updates

If the Runtime cannot find npm alongside Node, it downloads a pinned npm installer on demand and verifies its SHA-512 digest. Concurrent requests and permission confirmations share the installer archive in memory until the Runtime exits. Each request unpacks its own copy. This cache excludes plugin packages and release metadata, so installs still need registry access. The Runtime limits retries for transient network errors and discards failed downloads and archives with invalid checksums.

In **Settings → Plugins**, follow the message for the step that failed.

- If the version check or download fails, verify the package name, version and access to npm from the Runtime host. For an incompatible release, compare the required and current API versions and choose a compatible release.
- For an invalid package, check the entry and manifest with `hh plugin validate`. For a conflict, check the plugin ID and the private data schema version. For activation or recovery failures, check the plugin state and Runtime logs before retrying.
- If the list fails to refresh after a confirmed install or update, the confirmation still stands. Changes are paused while the list is stale. Reconnect and select **Refresh list** to reload the status without repeating the operation. If the original request lost its reply, check the installed version and state before submitting it again.

### Create a plugin with a settings page

Run the following in an empty working directory. The generator refuses to overwrite an existing project. It creates a configurable greeting, an English and Chinese settings page and a test. The project needs no dependency installation or Runtime connection.

```sh
hh plugin create @example/hello-harness
cd hello-harness
npm test
hh plugin validate .
npm pack --ignore-scripts
hh plugin validate example-hello-harness-0.1.0.tgz
```

After editing `ui/index.js`, run `npm run build` to refresh its digest before validating and packing again. Use the steps below to try the archive.

### Validate a plugin before publishing

Run `hh plugin validate [directory|file.tgz]` on the machine that holds the built files. Omitting the path checks the current directory. In a built host checkout, try the bundled fixture.

```sh
pnpm hh plugin validate ./tests/fixtures/clock
npm pack ./tests/fixtures/clock --ignore-scripts
pnpm hh plugin validate ./example-clock-1.2.3.tgz
```

The command works offline without a running Runtime, `HH_URL` or `HH_API_TOKEN`. It reads the files without importing the plugin, installing dependencies or executing package scripts. It checks package identity, the Runtime API range, entry and export, permission declarations, local imports, and UI file paths and SHA-256 digests. For literal manifests, including those wrapped in `defineExtension` or `defineChannel`, it also compares the kind, contract, version and requested capabilities with the package metadata.

A successful check prints JSON. Review `warnings` for computed imports or definitions that need a local trial. A failed check prints the reason and exits with a nonzero code. Directory checks consider the `files` patterns. Validate the actual archive before publishing so that ignore rules or a packaging step cannot hide missing files. Archive limits are 4,096 entries, 8 MiB per file and 64 MiB in total. Use regular files under `package/`.

**SDK dependencies.** Use `@hi-harness/plugin-sdk` and `@hi-harness/plugin-sdk/browser` for public APIs. Import types such as `PluginManifest` and `JsonValue` from the SDK. Declare packages imported by the shipped JavaScript as runtime dependencies. The validator rejects private workspace packages such as `@hi-harness/contracts`, old `@hh/` imports, host-only SDK exports and local dependency paths. Checks cover npm aliases, static member access on SDK namespace imports and relative or absolute paths in runtime dependencies. Ordinary npm dependencies are supported. Static checks do not verify third-party code or guarantee successful activation.

For a relative CommonJS call like `require('./helper')`, the validator and the development launcher check the exact file, then `helper.js` and `helper.json`. Use the exact file path in an ES module import.

### Try a local directory or packed archive

**Try the build in the desktop app.** In **Settings → Plugins → Try local plugin**, choose a built folder or an npm `.tgz`. **Review files** sends the selected content to the connected Runtime, which checks the package without running it. A folder sends only `package.json`, the entry script and declared UI files. Bundle the entry first or use a packed archive for relative imports. An archive sends the whole file. Keep the selection and unpacked contents within 8 MiB and 512 files. No dependencies or install scripts run during setup.

Check the Runtime, package identity and permissions before confirming trust and selecting **Start trial**. A trial cannot replace an existing ID. **End trial** or restart the Runtime to discard trial settings, private records and credentials. Disabling and enabling the same trial preserves that data. Ending a channel trial drains pending writes and releases its in-memory state. A new trial starts empty. Use test accounts because the plugin can still access the host and external services.

**Start a development Runtime.** From the host checkout, start a development Runtime with one of these commands. The clock fixture works without an npm publication.

```sh
pnpm runtime:dev --local-plugin ./tests/fixtures/clock

# Stop the first Runtime, then test exactly what the package ships.
npm pack ./tests/fixtures/clock
pnpm runtime:dev --local-plugin ./example-clock-1.2.3.tgz
```

For the desktop use `pnpm dev --local-plugin <path>` on macOS or `pnpm desktop:windows:dev --local-plugin <path>` on Windows with a locally managed Runtime. Open **Settings → Plugins**, enable **Test clock**, then open its settings page. Repeat the flag to load multiple plugins with unique IDs.

For directory trials, `pnpm dev` checks the running Runtime **without executing plugin code in the launcher**. Reuse requires matching IDs and source fingerprints for every trial started with `--local-plugin`. If you omit the flag, stop any Runtime launched with it first. Trials started in Settings are independent of the launch flags. Each fingerprint covers the resolved directory path, `package.json` metadata, the compiled entry, its transitive relative imports and declared UI files. An installed npm plugin with the same ID cannot satisfy this check. If the sources differ, a computed import or dynamic manifest prevents verification, or you are testing a `.tgz`, stop the running Runtime and restart with all intended `--local-plugin` flags.

Compile a source directory's JavaScript entry first. Directory loading computes UI digests from the working files. An archive installs into a temporary directory with dependency install scripts disabled and verifies the UI digests shipped in the archive. The archive trial uses the declared permissions. Only load trusted development packages. Use registry names with `hh install`.

Trial configuration, enablement, private `ctx.storage` records and `ctx.secrets` stay in memory for each assistant. A trial npm channel has its own connection, checkpoints and sync status. Disabling and re-enabling a trial keeps its records for this Runtime session. Restarting, including an automatic development restart, clears them. Restart without the flag to recover the installed plugin’s original version, settings, records and credentials, even when both plugins have the same ID.

**Side effects still apply.** Trial code runs with the Runtime’s OS privileges. Shared storage hooks, events sent to the host, files written directly and calls to external services can affect real data. Use a separate development data directory and test accounts for those operations.

### Check for and apply updates

Run these commands in a terminal or submit them directly in Main Chat. Use `./hh` in the Runtime product directory, `hh.cmd` on Windows or `pnpm hh` in a built checkout.

- `hh update --check` lists available versions without downloading or activating new code.
- `hh update` checks and updates all npm plugins installed for the selected assistant.
- `hh update @example/clock` limits the update to one installed package. Add `--check` to preview it.

After you open **Settings → Plugins** with installed npm plugins, an authorized desktop session checks for updates and repeats the check every 24 hours, even with Settings closed. A hint appears in Settings. You decide whether to install the update. Run `hh update --check` for a fresh result at any time. Read-only checks share pending requests for the same package and run up to four registry lookups at a time. You can revoke access or disable a plugin while checks are pending. Results for replaced installations are discarded.

While `hh update` checks the registry and downloads a package, another client can still revoke permissions, disable a plugin or save configuration. If the target installation or its settings change before the switch, the Runtime discards the staged update. Review the current state before retrying.

The command queries npm’s `latest` tag. It skips bundled plugins and only installs higher versions according to SemVer. This includes major releases and extensions originally installed at an exact version. Review updates with `--check` before running new code. Configuration and enabled or disabled state are preserved. A failed check or activation leaves the previous version in place and other updates continue. Successful updates persist across restarts.

The CLI prints a JSON array with a status for each package. `current` means no newer version was found, `available` means a newer version was found during a check, and `updated` means the new version was installed. A `failed` result sets the exit code to 1.

### Inspect, disable or roll back a plugin

Run `hh plugin list` for the selected assistant, then use the manifest ID with `hh plugin info hello-harness`, `hh plugin disable hello-harness` or `hh plugin enable hello-harness`. These commands use your Runtime connection and omit configuration values from their output.

- In **Settings → Plugins → Details**, check the package, source, version, author and Runtime API range when supplied. Compare permissions with the previous version. The latest activation time and up to 20 recent events are kept in memory. Diagnostics include failed notification handlers and resource callbacks. They use host event codes and omit raw exceptions and command output.
- For an installed npm plugin, choose **Revoke** to withdraw a permission. This stops the plugin and keeps it disabled across restarts. Use **Review permissions** to approve all required permissions again. Enabling alone cannot restore them. Approval restores the revoked permissions for the selected installation and enables it without downloading or switching versions. One confirmation covers the full set, including any basic capabilities declared only in the JavaScript manifest. The limit for `hhPlugin.permissions` remains 32.
- **Roll back** downloads an exact version from the registry. The history keeps up to ten other versions successfully installed for this assistant. Check any permissions requested again. Successful changes keep the current configuration and enabled or disabled state. Rollback does not restore an earlier data snapshot. If the package is unavailable, incompatible or requires downgrading the data schema, the current version stays installed.

### Uninstall and manage local data

Run `hh uninstall <target> [--id|--package] [--purge]` in a terminal or Main Chat. Use a plugin ID or npm package name without a version. If the target matches two different plugins, the Runtime rejects the command without removing either. Built-in plugins cannot be uninstalled.

| Command                                   | Effect                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------- |
| `hh uninstall @example/clock --package`   | Select the npm package and keep its private data.                               |
| `hh uninstall example-clock --id`         | Select the manifest ID and keep its private data.                               |
| `hh uninstall example-clock --id --purge` | Select the manifest ID and permanently delete its Runtime-managed private data. |

In **Settings → Plugins**, **Uninstall** targets the selected installation. If the Runtime restarts, another client replaces the package, or permissions are revoked again, the Runtime rejects the old confirmation. Review the refreshed details before trying again. The deletion checkbox starts unchecked. The desktop and Main Chat confirm whether the data was kept or deleted. The CLI reports `data` as `retained` or `purged`.

**By default**, the Runtime stops the plugin and removes its registration, settings and grants. It keeps private records and their schema version, plugin credentials, and local channel connections, checkpoints and sync state. A reinstall can reuse them only under the same account and assistant with the same npm package name, manifest ID and kind. Approve any required permissions again. A newer schema requires migration, and a downgrade is rejected.

**To delete that data**, add `--purge` when uninstalling or check **Also permanently delete this plugin’s local data** before confirming. This also removes local channel webhook secrets, checkpoints and sync groups, including groups hidden by read hooks. Delete hooks still apply. Shared event history, files the plugin wrote directly and data in external services remain. Revoke remote access separately. Older credentials in shared storage may remain on disk if only a one-way hash identifies them. The plugin loses access to those credentials.

### Grant permissions to one package

The install command accepts the five basic extension grants above for compatibility. Declare sensitive access in `package.json` under `hhPlugin.permissions`. The Runtime checks these declarations before importing the entry point. Declare the matching capabilities in the exported manifest. Use `storage:intercept` in the manifest and name **each** collection in the permission list. The plugin registry is protected.

```json
{
  "hhPlugin": {
    "kind": "extension",
    "entry": "index.js",
    "permissions": ["hooks:listen", "storage:intercept:events"],
    "schemaVersion": 2,
    "exclusive": true
  }
}
```

For this example, review both grants and run `hh install @example/audit --allow=hooks:listen,storage:intercept:events`. An update requesting additional access returns `approval_required` and `requiredPermissions`. Reissue a named command such as `hh update @example/audit --allow=hooks:listen` after reviewing the change. Other packages keep updating. Bulk grants and grants with `--check` are rejected. The check flag queries versions only. For older packages the Runtime learns basic grants when it imports the JavaScript manifest and checks additions before activation. Install only trusted code.

Use `events:read` to read an event by ID, `channels:invoke` to call a connected tool, `channels:deliver` to send a delivery, `channels:manage` for channel management requests and `secrets:manage` for plugin-scoped credentials. Access also depends on the connected account and the host services.

### Observe changes and release resources

Register hooks during setup. `api.hooks.on('message', handler)` observes new messages, `'conversation'` receives conversation change records and `'event'` receives newly ingested events. Notifications are scoped to the assistant, run asynchronously after commit and have no durable replay. A failed handler cannot roll back the original write. Use `api.storage.intercept` for transactional reads, writes or deletes on approved collections. Keep these transforms pure.

```js
async function create(api) {
  api.hooks.on('message', async (message) => {
    await recordMessage(message, api.signal);
  });
  api.resources.interval(() => refresh(api.signal), 60000);
  api.resources.listen(bus, 'change', onChange);
  api.resources.defer(() => socket.close());
}
```

Supply your own handlers, event target and socket. The host aborts the activation, drains tracked calls, calls `stop()` and runs deferred cleanup in reverse order. Register cleanup as soon as a resource is acquired. Set `hhPlugin.exclusive` for a single-consumer socket or port. Exclusive updates stop the old instance first and attempt to restart it if replacement fails. Allow for a brief interruption. A `restore_failed` result requires manual inspection.

Increase `hhPlugin.schemaVersion` for private data changes. Export `migrate(value, from, to)` next to `create` to return the new JSON value for each existing record. Support upgrades that skip releases. The host commits all record changes and the saved plugin version in one transaction, including for disabled plugins. Migration failures roll back and schema downgrades are rejected. Migrations cannot change host database tables. Avoid external effects in migration code.

### Add a channel without restarting

Declare `"hhPlugin": { "kind": "channel", "entry": "index.js" }`. Export a `PackageChannel` with a channel manifest, presentation and `create(context)` returning a `ChannelAdapter`. Include `authorization.begin/status/revoke` if sign-in is needed. Implement `discover`, `configure` and `settings` for subscriptions. Save checkpoints through the channel context and honor its abort signal. Use discovery for tools. Each installed channel supplies one connection per assistant.

Run `hh install @example/news --allow=channel:register`, open **Settings → Connections → Add connection** and select the source. Authorization and connection are separate from installation. Disabling hides the channel and releases the adapter. Enabling or updating restores a previously connected source. Explicit disconnection persists. See `tests/plugins/npm-lifecycle.integration.test.mjs` for a working channel and upgrade fixtures.

### Configure a channel in Connections

Channels that only need `create` keep their existing flow. With SDK 0.2.0 and Runtime API `^1.1.0`, a channel can instead define `setup({ config, signal, secrets, http })`. It runs once per assistant activation and returns `{ create, authorization? }`. Use the setup signal for registration lifetime and the adapter signal for a single connection.

- Keep `channel:register` in `hhPlugin.permissions`. Include each additional grant you use (`http:register`, `secrets:manage`) in both that array and `manifest.capabilities`.
- Register plugin HTTP handlers in setup. Validate changes in the POST handler. Use `secrets.read/write/delete` for credentials. A restoring channel may read its saved credentials during activation. Writes and deletes require an enabled plugin. Return only public settings and authorization state to the UI.
- Set `presentation.setupBeforeConnect: true` to open details before sign-in. In `hhPlugin.ui.contributions`, append a slot targeting your own manifest ID. A negative order puts the tab before Details. For a plugin named `news`, use this entry.

```json
{
  "id": "access",
  "kind": "slot",
  "target": "connections.detail.news",
  "mode": "append",
  "label": "Access",
  "labels": { "zh-CN": "访问权限" },
  "order": -1
}
```

Use the desktop entry and file hashes described below. The entry's `mount(element, context)` returns an object with `unmount()`. Use `context.client.request('GET', '/profile')` and `context.client.request('POST', '/profile', changes)` from the tab. The same tab remains available after connecting. The host owns Connect and Disconnect. Implement `authorization.revoke` to clear the local grant. For polling diagnostics, declare `syncGroups` and report progress using the adapter context's `reportSyncStatus(status, 'poll')`.

For a channel with `setupBeforeConnect`, put the form in the first plugin tab and return an async `beforeSubmit()` alongside `unmount()`. The desktop keeps this tab mounted while the user reads **Details**. When the user selects **Connect**, the desktop waits for the hook before starting authorization. Validate and save the form in the hook. If validation or saving fails, show the error with `context.showFeedback` and reject the promise. The form stays open for correction. Plugins without this hook can still save settings separately.

### Add a desktop settings page

Hi-Skydive 0.1.0 is an opt-in example in `plugins/extensions/hi-skydive`. On macOS 14 or later run `pnpm dev` and enable Hi-Skydive in **Settings → Plugins**. The first visit builds the bundled driver and requires network access and Xcode Command Line Tools. On macOS 27.3 or later the user must approve control of the entire Mac and all apps in **System & App Protection Override**. Earlier versions use **Accessibility**. Screen Recording requires separate consent.

In Chat or a Goal with host tools enabled, ask “Use Hi-Skydive in Calculator to press 5, +, 7 and = in order. Check the display and stop.” The bundled tool is `skydive_computer`. With **Automatically select and control a window** enabled in Hi-Skydive settings, a user-initiated `observe` can match an existing window by `app` and `title` without prompting. The model may receive candidate app names, matching titles and the selected window’s controls and recognized text. Refine ambiguous matches and stop if no window matches. With the switch off, the local picker offers **Allow for this task** and **Ask each time**. Check the result before continuing and call `stop` when done. Standalone trials require native resources from the host and use `plugins_discover` and `plugins_execute`.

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

After you grant control for a run, `skydive_computer` reuses one driver connection for the selected window. Per-action approval and separately reviewed foreground actions use short-lived connections. Changing targets, stopping, disconnecting or idling for two minutes releases the old connection and AX baseline. Each `view` works once and expires after 90 seconds.

Choose the window observation to fit the next action. Omitting `mode` preserves the existing `observe` behavior.

- `{"action":"observe","app":"Calculator","mode":"ax"}` reads accessibility controls without taking a screenshot. The first result has `ax.change: "full"`. Subsequent reads can return `diff` with replacement lines prefixed by `~`, or `no_change` with empty `controls`. Always use the newest `view`. Target `click`, `type` or `set` by row or unique name. The driver rechecks the window and control before input. Renumbering or a lost baseline triggers a full read. Pass `"disableDiffing":true` to request one explicitly. Switch to combined observation on `ax.partial` or `ax_unavailable`.
- `{"action":"observe","mode":"screenshot"}` requires image sharing and a tool that can return images. It skips OCR and returns the image and coordinate mapping without controls. Use mapped window coordinates only when `vision.aligned` is true.
- `{"action":"observe","mode":"combined"}` is equivalent to `vision:true`. It returns controls, local OCR and available targeting information, with an image when sharing is allowed. Omit `vision` when specifying `mode`. After visual observation the next AX read starts a new baseline.

For example, document content can precede the toolbar in the accessibility tree. Hi-Skydive keeps the window controls returned by the driver and their original row numbers, so you can target a trailing button by name or row even after 8,000 characters. The system can still return a partial tree. Long windows can use more input tokens on the first read. Subsequent reads can reuse incremental updates.

Window tasks use native AX roles, labels and placeholders to find controls, including search fields. A task can click a complete, uniquely identified control in a partial tree after the driver rechecks its row, parent and bounds in the same window. If a click only moves focus, the AX tree may stay unchanged. The task can type after verifying that the intended field still has focus. It will not retry an unconfirmed input on the unchanged row. A standalone partial AX observation still requires a new observation before input. For duplicate list items, explicit parent relationships and child text can identify the enclosing row. An incomplete list or ambiguous grouping requires a visual check.

If a window changes during capture, the task can inspect the image and review a result. It must get a fresh view before acting. After an aligned capture, a single click on a named control or a high-confidence OCR label that can be uniquely identified as described above can survive an unrelated redraw. The driver checks the controls, window header and pixels around the target locally. For a list row it checks the entire column. Other coordinates, keyboard actions and restored visual views still require a full match.

A failed task can include the operation `stage` and underlying `cause`. For example, `stage: "restore"` with `cause: "disconnected"` means the connection closed during window recovery. `lastDispatch: "unattempted"` refers only to the last operation.

On native Codex routes that offer `VisualInference.withSession`, fast decisions in one `task` share a temporary conversation. After an initial control list, the model can receive just changed rows and current focus. For example, clicking Search can move focus without changing any row text. The driver still checks actions against the full current state. Returning from an image to AX starts a fresh baseline. Crop localization and completion review each use independent calls. The session ends with the task. Other routes continue to use independent requests.

When the model reports token usage, `usage.tokens` totals the reported input and output tokens for the task. This count does not stop the task. The model's context window still applies to each request.

The result includes `route` and `decisions` counts for accessibility, vision, crops, slow reviews and recovery. A skipped action can be reconsidered after a fresh observation. Uncertain dispatch stops the task. Only `completed` indicates that the model verified the goal. A `sent` receipt confirms dispatch alone. Stop on `paused`, `failed`, `cancelled` or `max_steps`. Never replay possibly committed input. Task exit releases the window grant.

To open an app, call `skydive_computer` with `{"action":"open_app","app":"Chrome"}`. Use the app name, localized name or bundle ID. For a running app, use `focus_window` to switch windows or `restore_window` to restore a minimized window. You can also use `observe` with `open: true`. Launching a new app requires local approval unless both automatic selection and foreground control are enabled.

With **Foreground control**, `list_apps` lists running apps by default. Use `{"action":"list_apps","app":"日历"}` to look up Calendar by its localized name, even when the app is closed. You can also search by application name or bundle ID. Search results are hints only. Searching never launches an app.

`{"action":"list_windows","app":"Chrome"}` includes identifiable minimized windows and windows on other Spaces. It reports focus, main window, minimization and readiness. Omit `app` to list visible windows only. Listing leaves focus and permissions unchanged.

With automatic selection enabled, a requested title takes precedence. Navigation requires an exact title. Without a title, the agent prefers the target app’s focused window, then its main window, then a single standard window. Unresolved document choices return `ambiguous_target`. Hi-Skydive attempts to restore the target from a hidden app, the Dock, Stage Manager or another Space. It waits for the same window’s position and dimensions to stabilize before reading. This may change focus or switch Spaces. If the window is replaced or remains a thumbnail, input stops. Switching targets invalidates the old `view`.

Use `{"action":"observe","scope":"desktop"}` to read the display containing the foreground window and get the `displays` list. Use `switch_display` with a `displayId` to inspect another screen. Desktop gestures are limited to the primary display. Specify `scope: "desktop"` and use system points from the top left within `displayWidth` and `displayHeight`. Target an app window for input on other displays. Never guess Dock coordinates.

`driver: "available"` means that the local driver and macOS permissions are ready. `taskAvailable` reports whether the plugin can run its own visual loop. `imageAvailable` reports whether the current tool can return an image. Check `taskUnavailableReason` or `imageUnavailableReason` when the corresponding flag is false. With screenshot sharing enabled, Antigravity can receive a separate MCP image when the ACP session advertises image input. Without a separate visual loop, the chat model can call `open_app`, `observe` and input actions one step at a time. Accessibility controls and local OCR text remain usable without an image channel.

During a Space switch, Hi-Skydive briefly retries empty reads on the same process and window. If Stage Manager shrinks an automatically selected window, the driver can try to restore it once per task observation or input call. A restored observation starts with a fresh capture. Before dispatching a pending action, the driver rechecks the bundle, process, window, controls and any required image. If initial navigation returns `window_not_ready`, check the target with `list_apps` or `list_windows` in the same run. Stop on cancellation, takeover or uncertain input delivery.

Check `imageAvailable` in `status` for current image support. Request an image using `skydive_inspect` with `image: true`. With a `region`, only the crop is sent. The `text` filter cannot be combined with image requests. Use visual coordinates only when `aligned: true`. Prefer a line’s `point`. To convert image pixels to window `frame` coordinates, add `mapping.left` and `mapping.top`, multiply by `scaleX` and `scaleY` respectively and round down.

In visual mode, ordinary window actions return fresh evidence. The `verifyEffect` flag asks the agent to check the result. Scroll within a long list and check the new contents. Observe again before deciding what to do after `stale_view`. Stop on `unknown_outcome` and never replay a send automatically.

A single click can activate its target once. After attempting an accessibility action, the driver checks the effect without sending a second pointer click. Native background left clicks omit the off-window primer. Chromium and Electron keep their compatibility path. Use `double_click` only for an intentional double click.

A single click can return `click`. A window task reports its latest click receipt in `lastClick`. Check `requestedCount`, `delivery` (`ax`, `pointer` or `unknown`), `dispatch` (`not_attempted`, `dispatched`, `verified` or `unknown`) and `requiresVerification`. A verified control effect still needs a separate goal check. Automatic tasks briefly compare window identity, geometry and focus. Optional `windowDelta` counts observed openings and closures. A menu that opens and disappears can pause the task with `transient_closed`. An uncertain AX action can report `ax_outcome_unknown`. If multiple new documents appear, `ambiguous_target` prevents an automatic switch. Inspect the result before deciding what to do next. Never replay a possibly completed click.

A plugin tool handler may use its optional second argument `attachImage` once for a PNG or JPEG data URL of at most 4 MiB encoded. Runtime supplies this callback for managed, non-delegated calls with a compatible driver. Codex receives the image via `inputImage`. The normal JSON output and Hi-Harness tool events carry only text and metadata. Plugins should separately check user consent.

`vision: true` returns both controls and recognized text. During an active task, `skydive_inspect` reuses its window without another picker and replaces the single-use `view`. On a stable frame, use a line’s `point` with the latest `view` for a click. A separate inspection honors automatic selection and grants read-only access. Watches still require separate approval.

For example, when asked to message File Transfer, use `find` and `insert` to search, then `observe` with `vision: true`. Distinguish the search field, result list and conversation header. Click a unique result, check the header and composer, then enter and verify the draft. Submit only once at the user’s explicit request and check the message area. Stop for login, ambiguous recipients or uncertain delivery.

For a one-time read, ask “Read the build status in the upper half of my window.” The agent calls `skydive_inspect` and answers from local English and Chinese OCR. The tool accepts an optional `question`, `app`, `title`, literal `text` filter and `region`. The region uses fractions of the window measured from the upper left. For the top half, use `{"x":0,"y":0,"width":1,"height":0.5}`. Use `includeControls: true` for a separate accessibility reading of an unfiltered full window. OCR may misread text. Its boxes refer to the crop and cannot authorize a click.

For a watch, ask “Watch the build window for 20 minutes. Notify me once when Build failed appears.” The bundled `skydive_watch` accepts `{"action":"start","title":"Build","durationSeconds":1200,"text":"Build failed"}`. To watch for a significant visual change, replace the text field with `"change":true`. Each start or resume requires read-only approval on the Runtime Mac, even with automatic window selection enabled. A watch survives the run and the settings page. Pause or stop it in Chat, in **Settings → Hi-Skydive**, or on the Mac sharing panel. Resume in the originating conversation or settings before the original deadline.

The driver captures the whole window locally before cropping. By default screenshots stay on the Runtime Mac. The one-time read sends recognized text and any requested controls to the agent. Watch conditions and outcomes can appear in Chat and notifications. A match ends the watch. The bundled extension uses the `conversation:push` grant to request reviewed output via `ctx.conversations.notify` and to record Goal matches in their originating conversation. The request receipt confirms submission. Delivery follows the account’s output policy. A standalone npm trial supports inspection only alongside the existing computer tool.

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

The repository includes an unpublished local test package in `tests/fixtures/clock`. In `package.json`, declare `contractVersion: 1`, `entries.desktop`, `files` and `contributions` under `hhPlugin.ui`. The browser JS entry exports `mount(element, context)`. List each file with its `path` relative to the package's `ui/` directory and its hex `sha256` digest. Update the digests when editing files. To add a settings page, use `kind: "page"`, `target: "app.navigation"` and `mode: "append"`. Only install trusted UI code, as it runs in the desktop WebView.

After installing the local fixture, open **Settings → Test clock**. The page reads the time, account and assistant ID from the plugin's `GET /status`. Switch between local time and UTC or sync manually. Disabling the plugin removes the page and revokes its asset URLs. Run `node --import ./scripts/dev/distribution.mjs --test tests/plugins/npm-install.integration.test.mjs` from the repository root to test installation and asset retrieval against a temporary local npm registry.

## Verify the example

Run the local development service. In plugin settings, enable **Debug tools** for the assistant you are testing. From an authenticated client, read `GET /v1/plugins/debug-tools/http/status`. The SDK equivalent is `pluginRequest('debug-tools', 'GET', '/status')`.

An example response immediately after startup, using the default prompt prefix:

```json
{ "fixture": true, "promptPrefix": "[DEBUG PLUGIN]", "reads": 0, "writes": 0 }
```

The counters belong to this plugin instance. A changed counter is fine. For a first edit, add an example field to the response body, rebuild, reopen the service and read the same endpoint. Finding the field verifies that the host loaded your change.

## Create a desktop theme

In **Settings → Appearance**, choose **Design a theme**. Describe the style in the editable Main Chat draft, optionally attach a reference image, then send it. For example, ask for a quiet tea garden with sage green chat bubbles and a darker evening version. You can also ask for a custom HH theme directly in Main Chat. To remix an existing theme, export it and attach a copy.

The built-in `hh-theme-builder` skill prepares a JSON file for colors alone or a ZIP with `theme.json` and local images in `assets/`. Choose **Import** in Appearance to apply the file. Use a new theme ID for a remix. To switch back, select your previous theme.

In Main Chat, ask to import the generated file and apply it, install only, list themes or switch to an installed theme. Name a custom theme to remove it, or say “delete this theme” to remove the current custom theme and restore the default. Built-in themes cannot be removed. The local runtime saves the selection even when the desktop is closed. Colors, wallpapers and decoration settings are saved separately for each local account and theme. Removing a custom theme clears its settings and keeps the original import file.

## Add a forward-facing pose to a Pet

Set the optional `pet.lookForward` to a zero-based index in the main atlas or to the path of a standalone PNG or GIF such as `assets/forward.gif`. Include a standalone image in the package with the same canvas size as the Pet. The desktop displays this pose while the pointer is over the center. When the field is omitted in either schema version, the desktop plays the current action.

## Add a message source

A channel plugin has a different boundary. It converts an upstream item into an `Event`, then uses the supplied channel context to publish it and save a checkpoint. Use a stable `request_id` for the same source item. An event receipt contains `eventId` and a status of `persisted` or `duplicate`. Advance the source checkpoint after durable acknowledgement. Preserve the source position if the result is unknown.

The Composio channel installs its CLI on first connection. It supports Windows x64, macOS arm64 and x64, and Linux arm64 and x64.

The public distribution connects Gmail through Composio. For example, a search for Gmail in `GET /v1/channel-applications?search=gmail` returns the Gmail toolkit with `pluginId` set to `composio` and `applicationId` set to `gmail`.

To show applications before remote images arrive, request `GET /v1/channel-applications?logos=deferred&search=gmail`. A plugin can return a cached `presentation.logo` and a `logoKey` of 64 lowercase hexadecimal characters. If the image is missing or unreadable, resolve that key with `GET /v1/channel-applications/{pluginId}/logos/{key}`. The plugin's optional `applicationLogo(context, key)` supplies the response's `logo` field, an image data URL or an empty string if unavailable. Clients that omit `logos` retain the original behavior.

The installed Windows desktop app offers **Windows notifications** during setup when paired with a local Runtime. The native picker merges apps from `shell:AppsFolder`, saved selections and, when access is granted, sources visible in Notification Center. It matches apps by AppUserModelID (AUMID), so users can choose a registered app before its first notification. Saving a nonempty selection requests access if needed. The catalog stays on the device. Only new notification previews from selected apps can reach the channel.

| Reference module                            | What to inspect                                                 |
| ------------------------------------------- | --------------------------------------------------------------- |
| `packages/contracts/src/plugin.ts`          | Manifest kinds and capability names.                            |
| `packages/plugin-sdk/src/api.ts`            | Factory, lifecycle, channel context and registration contracts. |
| `plugins/extensions/devtools/src/index.ts`  | A small HTTP extension and its returned status body.            |
| `plugins/channels/feishu/`                  | Chat, document and mail tools with separate collectors.         |
| `distributions/public/plugin-packages.json` | Plugin selection and host grants in the hi harness build.       |

## Receive events from a script

In **Settings → Connections → Add connection**, select **Webhook**. Name the channel, optionally choose an image, then select **Create** and **Copy URL**. Create a separate channel for each source. Editing its name or icon keeps the same URL. Anyone with the URL can send events to that channel. Keep it private and use a reachable HTTPS Gateway for remote senders.

Set `WEBHOOK_URL` to the copied address and send any JSON value. In **Activity**, each event shows its channel name and icon. If the payload has a `title` and `text`, they appear first. Otherwise you can read the JSON preview. Open the event details to view and copy the full JSON.

```sh
curl --json '{"event_id":"build-184","project":"Atlas","status":"failed"}' "$WEBHOOK_URL"
```

Each POST creates one event with the original JSON as its body. An optional nonempty string `event_id` deduplicates retries within that connection. The response contains one receipt with `eventId` and `persisted` or `duplicate`. The assistant processes the event asynchronously under its current event routing settings. Disconnect to stop receiving events. Copy the URL again if the Gateway address or port changes.

## Connect the browser extension

The desktop app includes the optional hi harness for Chrome connection. On first use, choose **Settings → Connections → Browser Side Chat → Connect** on the Mac, then select that instance in the extension. This gives the selected agent one tool, `get_browser_state`. Use `read` for the active tab, `read_viewport` for the visible text, and `read` with `includeContent: true` for a saved full-page snapshot. Chrome starts a Native Messaging helper to reach the selected instance. The plugin sends messages through the host conversation service. The sidebar reads history through the Client SDK and Gateway. The plugin handles browser grants, page capture and task feedback. A previously paired instance restores access in the background. Native runtimes read the tool schema from the installed catalog. Starting or stopping the desktop service and opening Main Chat do not wait for the browser connection.

## Speech input and read aloud

ASR and TTS model cards and their configuration dialogs expose switches for the same enabled setting. OpenAI transcription offers common-language hints: by default, English UI uses English, Chinese UI uses Chinese and English, and other locales use automatic detection. An explicit selection overrides this default, including automatic detection. Both dictation and live transcription use the selected hint.

The bundled `openai-asr` and `openai-tts` extension IDs are retained for existing installations. Their model settings support OpenAI, Doubao Voice and Alibaba Cloud Bailian, as well as the existing OpenAI-compatible services. Provider protocols are adapted on the Runtime Service; standard API keys never enter the chat renderer.

Voice input is visible only when the transcription plugin is enabled and its model settings have an API key and are enabled. Dictation records audio and inserts the final transcript on stop. Live transcription updates a temporary transcript in the composer while recording, then replaces it with the final transcript on stop. Cancel restores the draft present before recording. Send waits for the final transcript and follows normal chat submission. Neither mode starts a voice-to-voice conversation. Recordings are limited to five minutes and are not saved as chat attachments.

The ASR settings select the file model (`gpt-transcribe` for OpenAI) and optionally a separate realtime model (`gpt-live-transcribe`). Doubao uses `seed-asr-realtime-2.0`; Bailian uses `qwen3-asr-flash-realtime`. These two providers use their streaming ASR for both input modes; dictation hides intermediate text. The existing audio-file Agent tool remains available for OpenAI-compatible file APIs.

Read aloud is independently visible when the speech output plugin and its keyed model settings are enabled. OpenAI uses `gpt-realtime-2.1-mini`, Doubao uses `doubao-seed-tts-3.0`, and Bailian uses `qwen3-tts-flash-realtime`. Choose an OpenAI voice from the list, or set a matching voice ID for other providers. The TTS settings offer a cancellable voice preview using the current unsaved model and voice; previewing does not save or enable the model. Preview clips are reused while the model settings page remains open, and Chinese previews include an English sentence. The desktop reads answers in bounded text segments and lets the user stop synthesis or playback. OpenAI's generative audio transcript is compared with the supplied text; changed wording is rejected. Model catalog access or saving a provider preset does not prove inference permission: confirm with a real recording and synthesis request.

The plugin HTTP interfaces are `/capabilities`, `/capture/start`, `/capture/push`, `/capture/finish`, `/capture/cancel` for ASR, and `/capabilities`, `/speech/start`, `/speech/read`, `/speech/cancel` for TTS. Each operation uses the existing authenticated account/Agent transport. PCM and output audio are transferred in bounded chunks. Sessions enforce caller ownership, sequencing, size limits, cancellation and expiry. Microphone capture and playback stay on the user's device, including with a remote Runtime. Disabling a plugin cancels its sessions.

Answer read-aloud audio is cached in the Runtime process for up to 12 hours. Cache entries are isolated by caller, speech connection (including credentials), and text. Replaying an unexpired entry avoids another synthesis request. The cache holds at most 32 entries or 64 MiB, evicts the least recently used audio when full, and is cleared when the plugin stops or the Runtime restarts. Settings voice previews keep their separate page-scoped cache.

### Extend media providers in a downstream distribution

Provider presets and protocol adapters are plugin-scoped extension points. Internal endpoints and authentication code belong in the downstream plugin, without changing desktop UI or publishing private integration details here.

Pass additional presets to `mediaModelForm({ services, ... })`; the same declaration supports image, ASR and TTS lists. Presets with an existing normalized URL override its label for this plugin only. Other plugins and built-in defaults are unchanged.

```ts
import { mediaModelForm, type MediaService } from '@hi-harness/plugin-sdk/browser';

const services: MediaService[] = [
  { name: 'Example gateway', url: 'https://models.example/v1', kinds: ['image', 'asr', 'tts'] },
];
export const mount = mediaModelForm({
  kind: 'asr',
  services,
  zh: ['语音转写模型', '选择语音供应商和模型。'],
  en: ['Speech transcription model', 'Choose a speech provider and model.'],
});
```

Standard model discovery reads `data[].id` from OpenAI-compatible gateways or `models[].slug` from Codex catalogs. If both lists are present, `data` takes precedence. The picker uses `display_name` when available and keeps the ID for requests. For a different catalog, pass `{ discoverModels }` as the fourth argument to `registerMediaModelSettings`. It receives `baseUrl`, the resolved `apiKey`, `kind` and an `AbortSignal`. Return model IDs, including deployment aliases, or `undefined` to fall back to standard discovery.

For a private speech protocol, pass an optional third argument to `registerSpeechInput` with `sampleRate`, `supportsRealtime`, `openTranscription` and/or `transcribeFile`. Pass `{ synthesizeSpeech }` to `registerSpeechOutput` for custom TTS, including settings previews. Adapters receive `SpeechConnection` and cancellation signals; streaming implementations return `TranscriptionStream`. They must honor cancellation. The SDK retains authenticated routes, caller ownership, chunk limits and cleanup. Image generation remains in the image plugin's provider handler. Keep any Agent tools delegated to the same downstream adapters.

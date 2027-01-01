# Hi-Skydive verification

## Decision and scope

The interactive control tool is `skydive_computer`. An interactive Chat or Goal run owns a window selected on the Runtime Mac. The driver only runs during a tool call. The tool returns control text and a one-use token. Foreground control and model image sharing are independent opt-ins. No raw image belongs in the tool JSON. Treat window data as untrusted.

The earlier preview and test player exercises remain in the session and broker tests for future work. They have no active HTTP routes. The host comparison is a development-only probe.

## Read-only canvas probe

From this plugin directory, use the signed driver with Screen Recording and Accessibility enabled. The fixture creates its own canvas, limits window selection to that process and substitutes a local grant and notification receiver. It exercises the real driver, Apple Vision, a top-half crop, two watch rules and one shared subscription. It does not exercise the native picker or deliver a real notification.

```sh
pnpm run build
pnpm run build:driver
swiftc native/Vision.swift probes/Canvas.swift -o "$TMPDIR/hi-skydive-canvas"
node probes/vision.mjs "$TMPDIR/hi-skydive-canvas"
```

## Repeat the probes

From this plugin directory, use a separately built v0.3.1 core checkout at commit `72524e4fa5beb60fcd5252292c1e0746e16eabcf`. The probe checks the checkout commit and loads its own JPEG dependency. Build its `packages/core` with its pinned dev dependencies and `tsc -p tsconfig.build.json`. This checkout is only needed for the host comparison. The driver probe can run independently.

```sh
pnpm run build
node probes/host.mjs /absolute/path/to/packages/core
pnpm run build:driver
node probes/driver.mjs "$PWD/dist/hi-skydive/Hi-Skydive.app/Contents/MacOS/hi-skydive-driver"
```

The host probe uses the actual loop, router and in-memory host with generated frames and scripted model output. The loop and router must make six calls for nine candidates even after a one-hour clock jump. The original executor uses frame 2 after rotation and replays on a stale response. The guarded fixture accepts the initial point (40, 30) and refuses rotation. The two-click burst drops to one after speech. Direct input bypasses the fast model. The normalized center (500, 500) becomes (80, 50) in a 160 × 100 frame. Any change requires review before updating the pinned commit.

The driver probe uses [0.86.0](https://github.com/trycua/cua/tree/cua-driver-rs-v0.86.0/libs/cua-driver/examples/turn-based) at commit `c0d4b49c851fc27859d9ecf39e6e3782900fb264`. It uses direct mode for a private metadata-only handshake, subscribes and expects a refusal before selection. The product launches this same private driver with `mcp --direct`. After local review of a Live menu or hover plan, it starts a separate `mcp --reviewed-pid PID` process limited to the selected PID. This actor offers only `computer` and cannot switch apps. It checks the same version and requires `apps`, `computer` and the preview resource. The pinned release supplies window enumeration in a text block containing JSON. A changed envelope must fail closed.

The pinned sparse checkout lives in `.runtime/hi-skydive/source`. Keep driver changes in `driver/hi_skydive.rs`, `driver/entry.patch` and `driver/native-click.patch`. The click patch sends a single mouse down/up pair for unmodified native app clicks, keeping browser and Chromium routing intact. When updating the upstream revision, review the patches, Cargo lockfile, Swift bridge versions, notices, permission and protocol checks, then rebuild with an empty cache. Restart the development Runtime after editing native sources.

After the normal workspace build, run from the repository root on macOS.

```sh
node --import ./scripts/dev/distribution.mjs --test tests/plugins/hi-skydive.unit.test.mjs tests/plugins/hi-skydive.integration.test.mjs tests/desktop/hi-skydive.platform.test.mjs
```

## Isolated macOS actions

With the development driver already authorized, run this probe from the repository root.

```sh
HH_DEV_HARNESS_RESOURCES="$PWD/distributions/public/dist" node plugins/extensions/hi-skydive/probes/actions.mjs
```

The probe compiles a disposable AppKit window and limits selection to its exact process, window number and random title. It checks actual events and values, including empty and multiline edits, drag, both scroll axes, middle click and a four-step Live turn. Copy, cut and paste exercise menu commands bound to a private named pasteboard. These commands and Shift+Left and a Shift drag use fixture approval with the real native writer lock. The probe never grants access to the general pasteboard. The system clipboard tools use synthetic receipts in unit tests.

The probe also checks right and middle drag sequences, Shift during a drag, page versus line wheel movement, Page Down at the focus and scrolling a named multiline control.

Run the same command with one of the following flags for a separate interactive check. Verify the target before each local approval. Both modes can move the real pointer.

- `--foreground` tests a triple click, a Shift click, a native menu command and a hover on the test window.
- `--desktop` tests a move, click, scroll and drag on the visible test pad. Keep the pad unobstructed on the primary display. Each approval permits a local screen capture and a single desktop gesture. Cancel if a displayed endpoint belongs to another window.

## Visual chat

Run `HH_DEV_HARNESS_RESOURCES="$PWD/distributions/public/dist" node plugins/extensions/hi-skydive/probes/chat.mjs` from the repository root with the plugin and macOS driver built. The probe activates a disposable app with a random bundle ID and window title. It uses the registered tools to search for a fictional conversation, click the canvas result using a cropped OCR point, verify the header and composer, type a draft and read back its local copy. The app has no external messaging capability. Image attachments are checked in memory without calling a model. Add `--scroll` to locate the result by scrolling. Use `--stage` to move the app into the Stage Manager sidebar first, or `--dock` to require actual minimization. Each variant asserts its starting state. Stage Manager can intercept minimization, in which case the Dock precondition fails.

Add `--windows` for a window-only check. This variant queries `list_apps` and `list_windows`, opens the fixture by bundle ID without a title, and verifies focus, full size and the original window ID. It sends no keyboard or pointer input. Combine it with `--stage` or `--dock` to test restoration. The probe requires existing macOS permissions and does not request them.

Add `--ax` to check a full AX read, unchanged revision, focus and targeted typing, a screenshot without OCR, a new AX baseline and a combined observation. All input stays inside the local fixture. Combine with `--loop` to verify three AX decisions for a named field, including focus-checked typing, followed by a visual review. Add `--mid-stage` to move the window into Stage Manager between the click and a fresh AX observation. This adds one wait decision and still requires exactly one click and one text input.

Add `--loop` to exercise the bundled single-window task through the registered tool. The probe uses the real CUA driver, scripted streaming replies and a fixed, disposable AppKit layout. It checks list, row, header, composer, action count and screenshot isolation. Combine it with `--stage` to test restoring the window before selection. Use `--loop --mid-stage` to move the selected window into Stage Manager after the list scroll and verify recovery before the row click. No model endpoint is contacted. Add `--crop` with `--loop` to verify a 512 × 384 crop from the same JPEG and the conversion of a crop click to the checked window.

### Independent windows

Run the following from the repository root with the authorized development driver. A local scripted model opens a separate AppKit detail window, closes it from inside the task and verifies the updated original window. Both clicks use current accessibility evidence. The fixture records the number of opens to detect a repeated action.

```sh
HH_DEV_HARNESS_RESOURCES="$PWD/distributions/public/dist" node plugins/extensions/hi-skydive/probes/chat.mjs --handoff
```

### Opt-in model acceptance

Run the following from the repository root on an authorized Runtime Mac with a built plugin, native driver, signed-in Codex CLI and a vision-capable model. Replace the model ID with your selection. This uses real inference and can incur usage. The test starts an ephemeral read-only managed conversation, gives it only the computer tool and restricts its first task to the randomly named fixture. Test-only preferences enable foreground control, image sharing and automatic selection. The model sees the synthetic window and test instructions. No personal conversation or real messaging client is needed. The simulated chat separately checks the recipient, one submission, exact content and an empty composer.

```sh
HH_DEV_HARNESS_RESOURCES="$PWD/distributions/public/dist" HH_SKYDIVE_MODEL=your-model-id HH_SKYDIVE_SCENE=stage node --import ./scripts/dev/distribution.mjs --test tests/harness/skydive-live.platform.test.mjs
```

Run the same command again with `HH_SKYDIVE_CONTEXT=isolated` for an independent-call baseline. Set `HH_SKYDIVE_SEARCH=1` on both runs to locate the fixture via its Search field instead of scrolling. The test subscribes to the in-process `hi-skydive.inference` diagnostics channel. Compare successful runs with the same action sequence. Each record reports the mode, session start or continuation, elapsed time, first streamed text when available, request text and image bytes and provider token counters when reported. The byte counts describe the new plugin input, excluding prior conversation and host instructions. Cached tokens are included in input tokens. Missing counters are unknown. No screenshots or prompt text are published by the channel.

Set `HH_SKYDIVE_GOAL=1` to exercise a direct Goal run. Use `HH_SKYDIVE_SCENE=window` for an ordinary window or `dock` for a minimized window. The Dock test requires the native minimized flag. Stage Manager can prevent this precondition. No test changes the system window manager.

The text-only implementation in `src/live` adapts [Linger-Skydive at 5486518c](https://github.com/simplexai-labs/linger-skydive/tree/5486518c86651fd6698335b2db1360a4018c4c3e/packages/core/src/live) under [MIT](../LICENSE.linger). It retains the frame, model and executor interfaces, single-step loop, repetition detection, token estimates and streaming line parser. It uses the local window grant and one checked frame in memory. It omits the Companion service, microphone, shell, shared memory, persistent timeline and speculative execution.

## Physical acceptance still required

Before testing, confirm that macOS attributes both privacy checks to `dev.hh.hi-skydive`. Verify Cancel, Show in Finder and Continue independently. Confirm that a denied request opens the corresponding privacy pane and that returning to the plugin only checks grants. Never grant the launching terminal access as a workaround. Local ad hoc signatures can change after recompiling the driver, so recheck permissions after rebuilding.

1. In a foreground Chat, enable automatic selection and request an observation of Calculator. Verify that only the matching window is used and no picker or floating panel appears. Return to **Settings → Hi-Skydive** and verify **Stop computer use** ends the grant. With multiple matching windows, check that only matching names and titles are returned for refinement. Without an explicit open request and with no matching window, check that no app is opened and no unrelated target is selected. Confirm the driver exits between requests. Turn off automatic selection for the manual tests.
2. Choose **Allow for this task**. Press 5, +, 7 and = in one run. Confirm there is one picker, no further prompts and a result of 12. Check readback for each sent input. Repeat with **Ask each time** and confirm each click requires approval. Verify cancellation, takeover, changed controls, a missing receipt and a reused view cannot produce another click.
3. Repeat in an interactive Goal with a disposable document. Check both set and type. Verify another run cannot reuse a grant. Confirm that plugin deactivation closes the local helper.

4. In a disposable session, check the ordered review of a batch and cancel it. Check that task access still prompts for a custom key and every clipboard action. Use non-sensitive, disposable clipboard text to check write and read. Change the clipboard during confirmation and verify the request stops.

5. On an isolated primary display, confirm a single `scope: "desktop"` gesture at a known point. Verify the local target and the event, reject a second gesture, and move a window over the point while a third prompt is open. Verify the last two send no input.

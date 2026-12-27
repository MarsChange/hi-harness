# Hi-Skydive verification

## Decision and scope

The current product tool is `skydive_computer`. An interactive Chat or Goal run owns a window selected on the Runtime Mac. The driver only runs during a tool call. The tool returns control text and a one-use token. It never returns the local window inventory or screenshots. Treat window data as untrusted.

The earlier preview and test player exercises remain in the session and broker tests for future work. They have no active HTTP routes. The host comparison is a development-only probe.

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

The pinned sparse checkout lives in `.runtime/hi-skydive/source`. Keep changes in `driver/hi_skydive.rs` and `driver/entry.patch`. When updating the upstream revision, review the Cargo lockfile, Swift bridge versions, notices, permission and protocol checks, then rebuild with an empty cache. Restart the development Runtime after editing native sources.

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

## Physical acceptance still required

Before testing, confirm that macOS attributes both privacy checks to `dev.hh.hi-skydive`. Verify Cancel, Show in Finder and Continue independently. Confirm that a denied request opens the corresponding privacy pane and that returning to the plugin only checks grants. Never grant the launching terminal access as a workaround. Local ad hoc signatures can change after recompiling the driver, so recheck permissions after rebuilding.

1. In a foreground Chat, enable automatic selection and request an observation of Calculator. Verify that only the matching window is used and no picker or floating panel appears. Return to **Settings → Hi-Skydive** and verify **Stop computer use** ends the grant. With multiple matching windows, check that only matching names and titles are returned for refinement. With no matching window, check that no app is opened and no unrelated target is selected. Confirm the driver exits between requests. Turn off automatic selection for the manual tests.
2. Choose **Allow for this task**. Press 5, +, 7 and = in one run. Confirm there is one picker, no further prompts and a result of 12. Check readback for each sent input. Repeat with **Ask each time** and confirm each click requires approval. Verify cancellation, takeover, changed controls, a missing receipt and a reused view cannot produce another click.
3. Repeat in an interactive Goal with a disposable document. Check both set and type. Verify another run cannot reuse a grant. Confirm that plugin deactivation closes the local helper.

4. In a disposable session, check the ordered review of a batch and cancel it. Check that task access still prompts for a custom key and every clipboard action. Use non-sensitive, disposable clipboard text to check write and read. Change the clipboard during confirmation and verify the request stops.

5. On an isolated primary display, confirm a single `scope: "desktop"` gesture at a known point. Verify the local target and the event, reject a second gesture, and move a window over the point while a third prompt is open. Verify the last two send no input.

import { setTimeout as delay } from 'node:timers/promises';
import { listInventory, readDisplay, reviewDesktopGesture, type VisualAccess } from './drive.js';
import { randomUUID } from 'node:crypto';
import {
  focusedEditableRow,
  protectedControls,
  sameControls,
  sameRows,
  type AXState,
} from './ax.js';
import { useAccessibility } from './live/grounding.js';
import { selectWindows, matchTitle, normalize } from './windows.js';
import {
  contextItem,
  contextMenu,
  type ContextMenu,
  findPanel,
  menuField,
  overlayPanel,
  panelAction,
  panelControls,
  type Panel,
  type PanelView,
} from './panels.js';
import { alignVision, clickRegions, readVision, recognize, type Inspection } from './vision.js';
import type { JsonValue, PluginHostContext } from '@hi-harness/plugin-sdk';
import { device, executable } from './device.js';
import { Driver, type ControlView, type Target } from './driver.js';
import {
  foregroundLive,
  isDesktop,
  needsConfirmation,
  parse,
  prepareSteps,
  replayKey,
  type Action,
  type Observation,
} from './actions.js';
import { pendingClick, type ClickReceipt } from './receipts.js';
import { WindowSession, canNavigateWindow, settleClick } from './window-session.js';
import { navigationGoal } from './live/route.js';
import { DriverSetup } from './setup.js';
import { stdio, type Peer } from './stdio.js';

export { computerTool } from './actions.js';

type Call = Parameters<Parameters<PluginHostContext['tools']['register']>[1]>[0];

const native = {
  local: (stop: () => void) =>
    stdio(
      device,
      [],
      (event) => {
        if (event.method === 'takeover') stop();
      },
      stop,
    ),
  driver: (reviewedPid?: number, lost?: () => void) =>
    new Driver(
      stdio(
        executable,
        reviewedPid === undefined
          ? ['mcp', '--direct']
          : ['mcp', '--reviewed-pid', String(reviewedPid)],
        () => {},
        lost ?? (() => {}),
      ),
      reviewedPid,
    ),
};

// Switching between a registry tree and a compact Live view can change
// indentation. This alone must never allow replay of unconfirmed input.
function changed(previous: Observation | undefined, controls: string) {
  return previous && !sameControls(previous.controls, controls);
}

type ViewEvidence = {
  menu?: ContextMenu;
  panel?: PanelView;
  ax?: Pick<AXState, 'revision' | 'partial' | 'focused' | 'targets'>;
  visual?: boolean;
  captureStart?: Observation['frame'];
  closeRow?: number;
  regions?: ReturnType<typeof clickRegions>;
  imageOnly?: boolean;
};

type Grant = {
  owner: string;
  local: Peer;
  allowRun: boolean;
  automatic?: boolean;
  // Only a task-authorized window can keep the direct driver and its AX baseline.
  driver?: Driver;
  hasCursor?: boolean;
  taskCursor?: boolean;
  desktop?: number;
  visualLoop?: boolean;
  windows?: WindowSession;
  sharesImage?: boolean;
  app?: string;
  title?: string;
  target?: Target & { app: string; title: string };
  unconfirmed: Map<string, Action['action']>;
  pending?: Observation & ViewEvidence & { token: string; expires: number };
  idle?: NodeJS.Timeout;
};

// The local chooser and bound window belong to one trusted run. Only the
// latest single-use view authorizes input, regardless of connection reuse.
export class Computer {
  private grant: Grant | undefined;
  private driver: Driver | undefined;
  private busy = false;
  private task?: { owner: string; controller: AbortController; goal: string };
  private epoch = 0;
  private phase = 'idle';
  private endedOwner: string | undefined;
  constructor(
    private setup: DriverSetup,
    private ports = native,
  ) {}

  summary() {
    return {
      phase: this.phase,
      busy: this.busy || !!this.task,
      allowRun: this.grant?.allowRun === true,
    };
  }
  stop(endRun = true) {
    if (endRun && this.task && !this.task.controller.signal.aborted) {
      this.task.controller.abort();
      return;
    }
    this.release(endRun);
  }
  // Releasing a failed native operation must preserve its receipt. Only an
  // external stop, takeover or deadline cancels the task itself.
  private release(endRun = true) {
    this.epoch++;
    const grant = this.grant;
    if (grant && endRun) this.endedOwner = grant.owner;
    this.grant = undefined;
    clearTimeout(grant?.idle);
    grant?.local.close();
    this.driver?.stop();
    this.driver = undefined;
    this.phase = 'idle';
  }
  private async finishCursor() {
    const grant = this.grant;
    if (!grant?.taskCursor) return;
    try {
      await grant.local.request('finishCursor', {}, 1000);
    } catch (error) {
      // A lost overlay during teardown cannot invalidate a verified task.
      if (!(error instanceof Error && ['disconnected', 'timeout'].includes(error.message)))
        throw error;
    }
  }
  private async choose(
    grant: Grant,
    driver: Driver,
    options: {
      app: string | undefined;
      title: string | undefined;
      goal: boolean;
      zh: boolean;
      automatic: boolean;
      showCursor: boolean;
      open: boolean;
      drive: boolean;
      navigate: 'open_app' | 'focus_window' | 'restore_window' | undefined;
    },
  ) {
    const { app, title, goal, zh, automatic } = options;
    const windows = await selectWindows(driver, grant.local, { ...options, restore: true }, () =>
      this.check(grant),
    );
    if (!Array.isArray(windows)) return windows;
    if (app) grant.app = app;
    if (title) grant.title = title;
    const followWindows = !!(this.task && automatic && options.drive && app && grant.sharesImage);
    const taskCursor = !!this.task && options.showCursor;
    const selected = await grant.local.request(
      'start',
      {
        agent: true,
        goal,
        windows,
        zh,
        app,
        title,
        automatic,
        shareImage: grant.sharesImage === true,
        ...(taskCursor && { taskCursor }),
        ...(followWindows && { followWindows }),
      },
      90000,
    );
    this.check(grant);
    if (selected.cancelled) throw Error('cancelled');
    const match = windows.find((w) => w.pid === selected.pid && w.window === selected.window);
    if (!match) throw Error('target_lost');
    grant.target = match;
    grant.automatic = automatic;
    grant.allowRun = selected.allowRun === true;
    grant.hasCursor = selected.cursor === true;
    grant.taskCursor = taskCursor && selected.taskCursor === true;
    if (followWindows && grant.allowRun && match.bundle && match.windowSize)
      grant.windows = new WindowSession(match.pid, match.bundle, match.window);
    return match;
  }
  private check(grant: Grant) {
    if (this.grant !== grant) throw Error('stopped');
  }
  private async validate(grant: Grant, target: Target, write = false) {
    this.check(grant);
    const state = await grant.local.request('validate');
    this.check(grant);
    if (state.error === 'window_not_ready') throw Error('window_not_ready');
    if (
      state.pid !== target.pid ||
      state.window !== target.window ||
      (write && state.writable !== true)
    )
      throw Error('target_lost');
    if (
      typeof state.width === 'number' &&
      typeof state.height === 'number' &&
      Number.isSafeInteger(state.width) &&
      Number.isSafeInteger(state.height) &&
      state.width > 0 &&
      state.height > 0
    )
      return { width: state.width, height: state.height };
    return undefined;
  }
  private arm(grant: Grant) {
    this.check(grant);
    this.phase = 'ready';
    grant.idle = setTimeout(() => {
      if (this.grant === grant) this.stop();
    }, 120000);
    grant.idle.unref();
  }
  private publish(
    grant: Grant,
    target: Target,
    snapshot: Observation,
    status: string,
    { help, ...evidence }: ViewEvidence & { help?: string } = {},
  ) {
    this.check(grant);
    const token = randomUUID();
    if (!evidence.ax) grant.driver?.resetAX();
    grant.pending = {
      token,
      ...evidence,
      controls: snapshot.controls,
      ...(snapshot.frame ? { frame: snapshot.frame } : {}),
      ...(snapshot.desktopFrame ? { desktopFrame: snapshot.desktopFrame } : {}),
      expires: Date.now() + 90000,
    };
    this.arm(grant);
    return {
      status,
      window: target.name,
      ...(evidence.captureStart && { clickOnly: true }),
      ...(evidence.closeRow !== undefined && { closeRow: evidence.closeRow }),
      ...(grant.windows && { windowGeneration: grant.windows.generation }),
      view: token,
      // Parent AX indices can point behind a panel. Only visual coordinates
      // from the combined image may identify a pointer target in this view.
      controls: evidence.panel ? '' : snapshot.controls,
      ...(evidence.panel && {
        panel: {
          ...evidence.panel.rect,
          ...(evidence.panel.focused && { focused: true }),
          ...(evidence.panel.panelOnly && { panelOnly: true }),
        },
      }),
      ...(snapshot.desktopFrame ? { desktopFrame: snapshot.desktopFrame } : {}),
      ...(snapshot.frame
        ? { frame: { width: snapshot.frame.width, height: snapshot.frame.height } }
        : {}),
      ...(help ? { help } : {}),
    };
  }
  private publishAX(
    grant: Grant,
    target: Target,
    state: AXState,
    status: string,
    internal: boolean,
  ) {
    const { controls, revision, change, partial, focused, delta } = state;
    const current = this.publish(grant, target, { controls }, status, {
      ax: {
        revision,
        partial,
        ...(focused && { focused }),
        ...(internal && state.targets && { targets: state.targets }),
      },
    });
    return {
      ...current,
      // Local grounding always needs the materialized tree. The task ledger
      // projects changes against the last tree actually seen by its model.
      controls: internal || status === 'stale_view' ? controls : (delta ?? controls),
      ax: {
        revision,
        change,
        partial,
        ...(focused && { focused }),
        ...(internal &&
          state.targets && { targets: state.targets.map(({ row, names }) => ({ row, names })) }),
      },
    };
  }

  // Called only after validating the interactive origin. A standalone
  // inspection must never create a grant that can send input.
  inspectBound(
    call: Call,
    zh: boolean,
    key: string,
    query: Inspection,
    attachImage?: (url: string) => void,
  ) {
    const owner = JSON.stringify([
      key,
      call.origin?.conversationId,
      call.runId,
      !!call.origin?.goalSession,
    ]);
    if (!this.grant && this.endedOwner !== owner) return;
    const input = {
      action: 'observe',
      ...(query.app ? { app: query.app } : {}),
      ...(query.title ? { title: query.title } : {}),
    };
    return this.invoke({ ...call, input }, zh, key, false, false, false, query, { attachImage });
  }
  async invoke(
    call: Call,
    zh: boolean,
    scope?: string,
    autoSelect = false,
    showCursor = true,
    allowOpen = true,
    inspection?: Inspection,
    access: VisualAccess = {},
    task?: AbortController,
  ): Promise<JsonValue> {
    let input: ReturnType<typeof parse>;
    try {
      input = parse(call.input);
    } catch {
      return { status: 'invalid_input' };
    }
    const direct = allowOpen && call.origin?.trigger?.kind === 'human';
    const drive = direct && access.drive === true;
    const attachImage = call.origin?.trigger?.kind === 'human' ? access.attachImage : undefined;
    if (input.action === 'status') {
      if (!this.busy && !this.setup.busy && this.setup.state.driver === 'loading')
        void this.setup.begin('check', zh);
      const taskUnavailableReason = !drive
        ? 'drive_required'
        : !access.shareImages
          ? 'image_sharing_required'
          : !access.inference || access.inference.signal.aborted
            ? 'visual_model_unavailable'
            : undefined;
      return {
        ...this.summary(),
        ...this.setup.state,
        configuring: this.setup.busy,
        autoSelect,
        drive,
        imageAvailable: !!attachImage,
        ...(!attachImage && {
          imageUnavailableReason: !direct
            ? 'interactive_run_required'
            : !access.shareImages
              ? 'image_sharing_required'
              : 'tool_image_unsupported',
        }),
        taskAvailable: !taskUnavailableReason,
        ...(taskUnavailableReason && { taskUnavailableReason }),
        ...(taskUnavailableReason &&
          drive &&
          this.setup.state.driver === 'available' && {
            help: 'Use individual calls for this task. Start with open_app or observe, then act on the latest view and verify. Accessibility controls and local OCR work without model images.',
          }),
      };
    }
    const origin = call.origin;
    if (
      !origin?.conversationId ||
      !origin.runId ||
      origin.runId !== call.runId ||
      origin.freshBackground ||
      origin.backgroundTask ||
      !(
        origin.trigger?.kind === 'human' ||
        (origin.goalSession && origin.trigger?.kind === 'session')
      )
    )
      return { status: 'interactive_run_required' };
    const owner = JSON.stringify([
      scope,
      origin.conversationId,
      origin.runId,
      !!origin.goalSession,
    ]);
    if ((this.grant && this.grant.owner !== owner) || (this.task && this.task.owner !== owner))
      return { status: 'busy' };
    if (input.action === 'stop') {
      this.stop();
      return { status: 'stopped' };
    }
    if (this.busy || this.setup.busy || this.task?.controller !== task) return { status: 'busy' };
    if ('view' in input && (!this.grant?.pending || this.grant.pending.token !== input.view))
      return { status: 'stale_view' };
    if ('view' in input && this.grant?.pending?.visual === false)
      return {
        status: 'stale_view',
        help: 'The visual evidence changed while being read. Observe the window again before sending input.',
      };
    if (this.endedOwner === owner)
      return {
        status: 'stopped',
        help: 'Access ended for this run. Do not reopen the picker. Wait for a new user request.',
      };
    let automaticTask = false;
    if (
      input.action === 'observe' &&
      input.navigation &&
      input.app &&
      !this.grant &&
      !task &&
      drive &&
      access.shareImages &&
      access.inference &&
      !access.inference.signal.aborted
    ) {
      const goal = navigationGoal(access.inference.requestText, input.app);
      if (goal) {
        // Retain the original navigation policy, including exact title matching.
        input = { action: 'task', goal, initial: call.input };
        automaticTask = true;
      }
    }
    if (input.action === 'task') {
      if (!drive) return { status: 'drive_required' };
      if (!access.shareImages) return { status: 'image_sharing_required' };
      const inference = access.inference;
      if (!inference || inference.signal.aborted) return { status: 'visual_model_unavailable' };
      if (this.grant || this.task) return { status: 'busy' };
      const controller = new AbortController();
      this.task = { owner, controller, goal: input.goal };
      const signal = AbortSignal.any([
        controller.signal,
        inference.signal,
        AbortSignal.timeout(180000),
      ]);
      const cancel = () => this.release();
      signal.addEventListener('abort', cancel, { once: true });
      try {
        const { runWindowTask } = await import('./live/task.js');
        const result = await runWindowTask(
          input.goal,
          input.initial,
          inference,
          signal,
          (command, attachImage) => {
            signal.throwIfAborted();
            return this.invoke(
              { ...call, input: command },
              zh,
              scope,
              autoSelect,
              showCursor,
              allowOpen,
              undefined,
              { drive, attachImage },
              controller,
            );
          },
          cancel,
          async (view, shot, region, attach) => {
            signal.throwIfAborted();
            const grant = this.grant;
            if (!grant?.target || grant.pending?.token !== view) throw Error('stale_view');
            await this.validate(grant, grant.target);
            const crop = await recognize(grant.local, shot, { region }, attach);
            await this.validate(grant, grant.target);
            return crop;
          },
        );
        if (result.status === 'completed') await this.finishCursor();
        return { ...result, route: automaticTask ? 'navigation' : 'task' };
      } finally {
        signal.removeEventListener('abort', cancel);
        delete this.task;
        this.stop();
        this.endedOwner = owner;
      }
    }
    const navigation = input.action === 'observe' && input.navigation;
    const desktop = input.action === 'desktop';
    const listing =
      input.action === 'list_apps' || input.action === 'list_windows' ? input : undefined;
    if (inspection && this.grant?.desktop) return { status: 'different_target' };
    if ((navigation || desktop || listing || this.grant?.desktop) && !drive)
      return {
        status: 'drive_required',
        help: 'Drive requires a direct user request and Settings → Hi-Skydive → Foreground control. Do not use other tools to bypass this setting.',
      };
    const screenshotOnly = input.action === 'observe' && input.mode === 'screenshot';
    if (screenshotOnly && (!attachImage || (this.grant && !this.grant.sharesImage)))
      return { status: 'image_unavailable' };
    const app = input.action === 'observe' ? input.app : undefined;
    const title = input.action === 'observe' ? input.title : undefined;
    const openApp = input.action === 'observe' && input.open;
    if (openApp && (!allowOpen || origin.trigger?.kind !== 'human'))
      return { status: 'interactive_run_required' };
    // Only explicit navigation may change the authorized surface. Revoke
    // its single-use view and local writer before opening the next one.
    if (
      this.grant &&
      (navigation || desktop || listing || (this.grant.desktop && input.action === 'observe'))
    )
      this.stop(false);
    if (
      this.grant?.target &&
      ((app &&
        normalize(app) !== normalize(this.grant.app ?? this.grant.target.app) &&
        normalize(app) !== normalize(this.grant.target.app)) ||
        (title && title !== this.grant.title && !matchTitle([this.grant.target], title).length))
    )
      return {
        status: 'different_target',
        help: 'This run is bound to another window. Do not act on it.',
      };
    const epoch = this.epoch;
    let dispatched = false;
    let stage = 'setup';
    let receipts: {
      click?: ClickReceipt;
      steps?: JsonValue;
      panelPoint?: { x: number; y: number };
    } = {};
    this.busy = true;
    try {
      const checking = this.setup.begin('check', zh);
      if (this.setup.state.driver === 'building')
        return {
          status: 'building',
          help: 'Check Settings → Hi-Skydive when the native build finishes.',
        };
      await checking;
      if (this.epoch !== epoch) return { status: 'stopped' };
      if (this.setup.state.driver !== 'available') {
        this.release();
        return {
          status: 'setup_required',
          ...this.setup.state,
          help: 'Open Settings → Hi-Skydive on the Runtime Mac and check permissions.',
        };
      }
      if (!this.grant) {
        stage = 'device';
        const local = this.ports.local(() => {
          if (this.grant?.local === local) this.stop();
        });
        this.grant = {
          owner,
          local,
          allowRun: false,
          unconfirmed: new Map(),
          sharesImage: !!attachImage,
        };
      }
      const grant = this.grant;
      clearTimeout(grant.idle);
      const previous = grant.pending;
      delete grant.pending;
      const open = async (reviewedPid?: number) => {
        stage = 'initialize';
        if (grant.driver) {
          if (reviewedPid === undefined) return grant.driver;
          // Reviewed foreground actors have different capabilities. Never
          // carry them or their snapshots into another invocation.
          grant.driver.stop();
          delete grant.driver;
        }
        const driver = (this.driver = this.ports.driver(reviewedPid, () => {
          if (this.grant === grant && grant.driver === driver && !this.busy) this.stop();
        }));
        await driver.initialize();
        this.check(grant);
        return driver;
      };
      this.phase = grant.target ? 'reading' : 'choosing';
      const chooser = grant.target ? undefined : await open();
      stage = 'selection';
      if (listing) {
        const available = await listInventory(chooser!, grant.local, listing.action, listing.app);
        this.check(grant);
        this.stop(false);
        return available;
      }
      if (input.action === 'desktop' || grant.desktop) {
        const driver = chooser!;
        let status = 'observed';
        if (input.action === 'desktop') {
          const ready = await grant.local.request('startDesktop', { zh });
          this.check(grant);
          if (ready.ready !== true) throw Error('denied');
        } else {
          if (input.action !== 'perform' || !previous || !grant.desktop) throw Error('stale_view');
          this.phase = 'confirming';
          const { gesture, dimensions, validate } = await reviewDesktopGesture(
            grant.local,
            grant.desktop,
            previous,
            input.steps,
            () => this.check(grant),
          );
          this.phase = 'acting';
          dispatched = true;
          const result = await driver.desktopAction(gesture, dimensions, validate);
          this.check(grant);
          await grant.local.request('release');
          if (result.status === 'denied' || result.status === 'unknown_outcome') {
            this.stop();
            return { status: result.status };
          }
          status = result.status;
          await delay(180);
          this.check(grant);
        }
        this.phase = 'reading';
        const display = await readDisplay(
          driver,
          grant.local,
          input.action === 'desktop' ? input.displayId : grant.desktop,
          () => this.check(grant),
          attachImage,
        );
        grant.desktop = display.displayId;
        const token = randomUUID();
        const dimensions = display.primary
          ? { width: display.displayWidth, height: display.displayHeight }
          : undefined;
        grant.pending = {
          token,
          controls: '',
          expires: Date.now() + 90000,
          ...(dimensions ? { desktopFrame: dimensions } : {}),
        };
        this.arm(grant);
        return {
          status,
          view: token,
          scope: 'desktop',
          ...display,
          ...(dimensions ? { desktopFrame: dimensions } : {}),
          ...(status === 'sent' || status === 'executed' ? { verifyEffect: true } : {}),
        };
      }
      const selected =
        grant.target ??
        (await this.choose(grant, chooser!, {
          app,
          title,
          goal: !!origin.goalSession,
          zh,
          automatic: autoSelect && origin.trigger?.kind === 'human',
          showCursor,
          open: openApp,
          drive,
          navigate: navigation || undefined,
        }));
      this.check(grant);
      if ('status' in selected) {
        this.stop(false);
        return selected;
      }
      let target = selected;
      const plan =
        'steps' in input && previous && previous.expires > Date.now()
          ? prepareSteps(input.steps, previous)
          : undefined;
      if (
        plan &&
        previous?.ax &&
        plan.actions.some((a) => !('row' in a) || !['click', 'type', 'set'].includes(a.action))
      ) {
        this.arm(grant);
        return {
          status: 'invalid_control',
          help: 'AX views support only targeted click, type and set. Observe again for other actions.',
        };
      }
      if (plan && previous?.imageOnly && plan.actions.some((a) => !('x' in a) || isDesktop(a))) {
        this.arm(grant);
        return {
          status: 'invalid_control',
          help: 'Use window coordinates or request fresh controls.',
        };
      }
      const confirm = plan && (!grant.allowRun || plan.actions.some(needsConfirmation));
      const single = plan?.actions.length === 1 ? plan.actions[0] : undefined;
      if (
        plan &&
        previous?.captureStart &&
        (!task || confirm || single?.action !== 'click' || isDesktop(single))
      ) {
        this.arm(grant);
        return { status: 'stale_view', help: 'Wait for a stable view before this action.' };
      }
      if (plan) {
        for (const action of plan.actions) {
          const pending = grant.unconfirmed.get(replayKey(action));
          if (!pending) continue;
          // A focus-only click can leave the AX tree unchanged. Typing is
          // distinct only with verified focus, rechecked before dispatch.
          if (
            task &&
            pending === 'click' &&
            single?.action === 'type' &&
            previous?.ax &&
            focusedEditableRow(previous.controls, previous.ax.focused) === single.row
          )
            continue;
          throw Error('unknown_outcome');
        }
        if (confirm) {
          this.phase = 'confirming';
          const approval = await grant.local.request(
            'confirmAction',
            {
              action: plan.actions.length === 1 ? plan.actions[0]!.action : 'batch',
              steps: plan.review,
            },
            90000,
          );
          this.check(grant);
          if (approval.approved !== true) throw Error('cancelled');
        }
      }
      const usesPixels = plan?.actions.some((a) => 'x' in a && !isDesktop(a));
      // In custom-drawn apps two conversations can have identical AX trees.
      const requiresFrame = usesPixels || (grant.visualLoop && !!previous?.frame && !!plan);
      const visualLoop = grant.visualLoop || (input.action === 'observe' && input.vision);
      const reviewed = plan?.actions.some(foregroundLive);
      const driver = chooser ?? (await open(reviewed ? target.pid : undefined));
      let bound = grant.driver === driver;
      const bind = async () => {
        if (bound) return;
        stage = 'bind';
        await driver.select(target.pid);
        this.check(grant);
        bound = true;
        if (grant.allowRun && !reviewed) grant.driver = driver;
      };
      const readAX = async (reset = false, checkFocus = false) => {
        await bind();
        stage = 'accessibility';
        const state = await driver.getAXState(target, reset, checkFocus);
        await this.validate(grant, target);
        if (task && state && (state.protected || protectedControls(state.controls)))
          throw Error('secure_input');
        return state;
      };
      // Restore at most once, before reserving input. The native device
      // retains the original grant and can only query its bound process.
      const refreshing = !!task && input.action === 'observe';
      let restored = false;
      const preflight = async <T>(read: () => Promise<T>): Promise<T> => {
        try {
          return await read();
        } catch (error) {
          if (
            !(error instanceof Error) ||
            error.message !== 'window_not_ready' ||
            restored ||
            (!plan && !refreshing) ||
            confirm ||
            reviewed ||
            !drive ||
            !autoSelect ||
            !grant.automatic ||
            !grant.app ||
            !target.bundle ||
            !previous ||
            previous.expires <= Date.now() ||
            !(previous.ax || ((requiresFrame || refreshing) && previous.frame))
          )
            throw error;
          this.check(grant);
          restored = true;
          stage = 'restore';
          await selectWindows(
            driver,
            grant.local,
            {
              app: grant.app,
              previous: target,
              drive,
              automatic: true,
              restore: true,
              zh,
              navigate: 'restore_window',
            },
            () => this.check(grant),
          );
          await this.validate(grant, target);
          bound = false;
          return read();
        }
      };
      stage = 'validation';
      const desktopFrame = await preflight(() => this.validate(grant, target, !!confirm));
      // A manual picker, watch or standalone inspection grants one window.
      // Automatic tasks can also inspect panels attached to the active window.
      const panels = !!(
        task &&
        drive &&
        autoSelect &&
        grant.automatic &&
        grant.app &&
        grant.allowRun &&
        grant.sharesImage &&
        target.bundle &&
        target.windowSize &&
        !reviewed &&
        !confirm
      );
      let panel: Panel | undefined;
      if (previous?.menu) {
        const allowed =
          (single?.action === 'click' &&
            'row' in single &&
            previous.menu.targets.some((item) => item.row === single.row)) ||
          (single?.action === 'key' && single.key === 'escape');
        if (!panels || !allowed) throw Error('panel_restricted');
      }
      if (panels && previous?.panel && !plan) {
        panel = await findPanel(driver, target, { previous: previous.panel });
        if (panel && panel.target.window !== previous.panel.target.window)
          throw Error('target_lost');
      }
      const preferAX = task && input.action === 'observe' && input.mode !== 'combined';
      const usableAX = (state?: AXState): state is AXState =>
        !!state && (!task || useAccessibility(this.task!.goal, state.controls, state));
      if (!panel && input.action === 'observe' && (input.mode === 'ax' || preferAX)) {
        const state = await preflight(() => readAX(input.disableDiffing, !!task));
        if (usableAX(state)) {
          if (changed(previous, state.controls)) grant.unconfirmed.clear();
          return this.publishAX(grant, target, state, 'observed', !!task);
        }
        // A degraded AX read is not an input anchor. Tasks can still inspect
        // the same authorized window visually.
        if (!task) {
          this.arm(grant);
          return {
            status: 'ax_unavailable',
            help: 'Observe with mode combined for visual evidence.',
          };
        }
      }
      // A blinking caret can temporarily change the lossless preview. Wait
      // briefly for the exact frame, with no input dispatched during reads.
      const readControls = async (expected?: Observation) => {
        stage = 'controls';
        let frame = await driver.controls(target, desktopFrame, visualLoop);
        this.check(grant);
        const until = Date.now() + 900;
        while (
          expected?.frame &&
          frame.frame &&
          expected.controls === frame.controls &&
          expected.frame.digest !== frame.frame.digest &&
          Date.now() < until
        ) {
          await delay(120);
          await this.validate(grant, target, !!confirm && !dispatched);
          frame = await driver.controls(target, desktopFrame, visualLoop);
          this.check(grant);
        }
        return frame;
      };
      const route =
        previous?.panel && single && panelAction(previous.panel, previous.frame, single);
      if (route === 'refresh') {
        if (!previous?.panel) throw Error('target_lost');
        // A transient parent redraw cannot authorize keyboard input. Consume
        // the old view but keep the panel identity for the next observation.
        return this.publish(grant, target, previous, 'stale_view', {
          visual: false,
          panel: previous.panel,
        });
      }
      const readFresh = async () => {
        await bind();
        const fresh = await readControls(
          requiresFrame &&
            !route &&
            !previous?.captureStart &&
            (previous?.visual || grant.visualLoop)
            ? previous
            : undefined,
        );
        if (task && fresh.protected) throw Error('secure_input');
        return fresh;
      };
      const visualRead = async (before: ControlView, query: Inspection, withImage: boolean) => {
        // When a redraw overlaps recognition, make one fresh read of the
        // same target. Never deliver the discarded frame or replay an input.
        for (let attempt = 0; ; attempt++) {
          if (task && before.protected) throw Error('secure_input');
          let image: string | undefined;
          stage = 'vision';
          let composed, panelView: PanelView | undefined;
          const retryPanel = async () => {
            if (!panel || attempt >= 2) throw Error('target_lost');
            await delay(150);
            this.check(grant);
            const next = await findPanel(driver, target, { previous: panel });
            if (next?.target.window !== panel.target.window) throw Error('target_lost');
            panel = next;
            before = await readControls();
          };
          if (panel) {
            const base = await driver.detail(target);
            try {
              const { image, ...state } = await overlayPanel(driver, grant.local, panel, base);
              composed = { ...base, image };
              panelView = { ...panel, ...state };
            } catch (error) {
              if (
                !(error instanceof Error) ||
                !['window_not_ready', 'stale_view'].includes(error.message)
              )
                throw error;
              await retryPanel();
              continue;
            }
          }
          const reading = await readVision(
            driver,
            grant.local,
            target,
            query,
            () => this.check(grant),
            withImage && attachImage && grant.sharesImage
              ? (url) => {
                  image = url;
                }
              : undefined,
            screenshotOnly,
            composed,
          );
          await this.validate(grant, target);
          const checked = await readControls(panelView ? undefined : before);
          if (task && checked.protected) throw Error('secure_input');
          await this.validate(grant, target);
          // A caret can blink behind a separately captured menu. Its own
          // verified pixels authorize only actions routed to that child.
          if (panelView && before.frame?.digest !== checked.frame?.digest)
            panelView.panelOnly = true;
          // A newly opened window may keep animating outside the target.
          // Retain both sides of OCR for a local pixel check before a click.
          const start =
            attempt &&
            !panelView &&
            task &&
            grant.windows?.inChild &&
            before.frame?.digest !== checked.frame?.digest
              ? before.frame
              : undefined;
          const vision = alignVision(reading, before, checked, panelView?.panelOnly || !!start);
          if (
            !vision.aligned &&
            !attempt &&
            before.frame &&
            checked.frame &&
            before.controls === checked.controls &&
            before.frame.digest !== checked.frame.digest
          ) {
            before = checked;
            continue;
          }
          if (panel) {
            const current = await findPanel(driver, target, { previous: panel });
            if (current?.geometry !== panel.geometry) {
              await retryPanel();
              continue;
            }
          }
          this.check(grant);
          if (image) attachImage?.(image);
          const evidence: ViewEvidence = {
            visual: vision.aligned,
            ...(panelView && { panel: panelView }),
            ...(vision.aligned && start && { captureStart: start }),
            ...(task &&
              vision.aligned &&
              !vision.truncated && {
                regions: clickRegions(vision.lines, vision.width, vision.height),
              }),
          };
          if (vision.aligned && !panelView && grant.windows?.inChild) {
            const row = driver.closeRow(target, checked.controls);
            if (row !== undefined) evidence.closeRow = row;
          }
          return { vision, checked, evidence };
        }
      };
      if (input.action === 'observe') {
        if (!inspection && !input.vision) {
          const fresh = await preflight(readFresh);
          if (changed(previous, fresh.controls)) grant.unconfirmed.clear();
          return this.publish(grant, target, fresh, 'observed');
        }
        if (!inspection) grant.visualLoop = true;
        // A restore during capture invalidates both the preview and its pixels.
        // Only return evidence from a complete read of the restored window.
        const { vision, checked, evidence } = await preflight(async () =>
          visualRead(await readFresh(), inspection ?? {}, !inspection || inspection.image === true),
        );
        if (changed(previous, checked.controls)) grant.unconfirmed.clear();
        const current = this.publish(grant, target, checked, 'observed', {
          ...evidence,
          imageOnly: screenshotOnly,
        });
        if (screenshotOnly) {
          const { controls: _controls, ...view } = current;
          return { ...view, vision };
        }
        if (!inspection) return { ...current, vision };
        return {
          ...vision,
          view: current.view,
          ...(current.frame ? { frame: current.frame } : {}),
          ...(inspection.includeControls
            ? { controls: { text: current.controls, capturedAt: Date.now() } }
            : {}),
        };
      }
      // AX can still report the original editor when only the Live preview
      // detects a thumbnail. After restore, repeat both checks before writing.
      const fresh = await preflight(async () => {
        if (previous?.ax && plan) {
          const row = single && 'row' in single ? single.row : undefined;
          const anchor = previous.ax.targets?.find((item) => item.row === row);
          // A full registry read revalidates the exact row even when an
          // unrelated region advanced the revision. Focus is checked separately.
          const now = await readAX(!!anchor?.identity, single?.action === 'type');
          const current = now?.targets?.find((item) => item.row === row);
          const sameTarget =
            !!anchor &&
            !!current &&
            current.identity === anchor.identity &&
            current.names.length === anchor.names.length &&
            current.names.every((name, i) => name === anchor.names[i]);
          const local =
            !!task &&
            !confirm &&
            !restored &&
            !!anchor?.identity &&
            sameTarget &&
            !!now &&
            (single?.action === 'click' || single?.action === 'type') &&
            sameRows(previous.controls, now.controls, plan.actions);
          if (
            !now ||
            (!local &&
              (previous.ax.partial ||
                now.partial ||
                now.controls !== previous.controls ||
                (grant.driver && now.revision !== previous.ax.revision))) ||
            (task &&
              plan.actions.some((action) => action.action === 'type') &&
              (!previous.ax.focused || previous.ax.focused !== now.focused)) ||
            (!!anchor && !sameTarget)
          ) {
            if (confirm) await grant.local.request('release');
            if (now) return this.publishAX(grant, target, now, 'stale_view', !!task);
            this.arm(grant);
            return { status: 'stale_view' };
          }
        }
        return readFresh();
      });
      if ('status' in fresh) return fresh;
      if (changed(previous, fresh.controls)) grant.unconfirmed.clear();
      const usesDesktop = plan?.actions.some(isDesktop);
      let changedFrame =
        requiresFrame &&
        (route
          ? restored ||
            !previous?.frame ||
            previous.frame.width !== fresh.frame?.width ||
            previous.frame.height !== fresh.frame.height
          : !!previous?.captureStart || previous?.frame?.digest !== fresh.frame?.digest);
      if (
        changedFrame &&
        !route &&
        task &&
        !confirm &&
        !reviewed &&
        previous?.visual &&
        // A bound restore has already revalidated PID, bundle and window ID.
        // Require the same window dimensions and exact local pixels as well.
        (!restored || (!previous.captureStart && target.windowSize && grant.automatic)) &&
        previous.expires > Date.now() &&
        single?.action === 'click' &&
        !isDesktop(single)
      ) {
        changedFrame = !(await driver.sameTarget(
          grant.local,
          target,
          previous,
          fresh,
          single,
          previous.regions,
        ));
        this.check(grant);
      }
      if (
        !plan ||
        !previous ||
        previous.expires <= Date.now() ||
        (!previous.menu &&
          (previous.ax
            ? !sameRows(previous.controls, fresh.controls, plan.actions)
            : previous.controls !== fresh.controls)) ||
        (usesDesktop &&
          (previous.desktopFrame?.width !== desktopFrame?.width ||
            previous.desktopFrame?.height !== desktopFrame?.height)) ||
        changedFrame
      ) {
        if (confirm) await grant.local.request('release');
        return this.publish(
          grant,
          target,
          fresh,
          !plan && previous && previous.expires > Date.now() ? 'invalid_control' : 'stale_view',
          {
            ...(previous?.panel && { panel: previous.panel, visual: false }),
            help: 'Nothing sent. Decide again using these updated controls and frame dimensions.',
          },
        );
      }
      const trackPanel =
        panels &&
        !previous.menu &&
        single &&
        (previous.panel ||
          single.action === 'click' ||
          single.action === 'insert' ||
          single.action === 'type' ||
          (single.action === 'shortcut' && single.shortcut === 'find'));
      if (previous.panel && (!panels || !single)) throw Error('denied');
      const session = panels ? grant.windows : undefined;
      const navigate = !!(session && single && canNavigateWindow(single));
      const rightClick = !!(session && single?.action === 'right_click' && !previous.panel);
      const trackWindows = navigate || rightClick || !!previous.menu;
      if (!confirm) {
        const reservation = await grant.local.request(
          'beginAction',
          trackWindows ? { trackWindows: true } : {},
        );
        this.check(grant);
        if (reservation.approved !== true) throw Error('denied');
      }
      const validate = async () => {
        const current = await this.validate(grant, target, true);
        if (
          usesDesktop &&
          (current?.width !== desktopFrame?.width || current?.height !== desktopFrame?.height)
        )
          throw Error('target_lost');
        if (previous.expires <= Date.now()) throw Error('stale_view');
      };
      // Check again under the native writer lock. A panel must be absent
      // before its trigger, or exactly match the model's current composite.
      let dispatchTarget: Target = target,
        dispatchView = fresh,
        actions = plan.actions;
      const visibleBefore = new Set<number>();
      const item =
        rightClick && single ? await contextItem(driver, target, fresh, single) : undefined;
      const field =
        trackPanel && !previous.panel && single?.action === 'click'
          ? await menuField(driver, target, fresh, single)
          : undefined;
      if (field) actions = [field];
      const inventory =
        session && (trackWindows || session.generation > 1)
          ? await session.inventory(
              driver,
              target,
              previous.panel?.focused ? previous.panel.target.window : target.window,
            )
          : undefined;
      this.check(grant);
      if (previous.menu) {
        if (!inventory) throw Error('target_lost');
        const current = await contextMenu(driver, target, inventory, previous.menu.window, fresh);
        if (current.identity !== previous.menu.identity) throw Error('target_lost');
      }
      if (trackPanel) {
        const before = await findPanel(driver, target, {
          ...(previous.panel && { previous: previous.panel }),
          inventory: visibleBefore,
          ...(inventory && { snapshot: inventory }),
        });
        if (before?.geometry !== previous.panel?.geometry) throw Error('target_lost');
        this.check(grant);
      }
      if (route && previous.panel) {
        const child = await panelControls(driver, previous.panel);
        if (
          child.frame.digest !== previous.panel.digest ||
          child.snapshot.controls !== previous.panel.controls ||
          (await findPanel(driver, target, { previous: previous.panel }))?.geometry !==
            previous.panel.geometry
        )
          throw Error('target_lost');
        dispatchTarget = previous.panel.target;
        dispatchView = child.snapshot;
        actions = [route(child.frame)];
      }
      await validate();
      this.phase = 'acting';
      dispatched = true;
      const display =
        showCursor &&
        grant.hasCursor &&
        !reviewed &&
        !usesDesktop &&
        !plan.actions.some((a) => 'delivery' in a && a.delivery === 'foreground')
          ? (mark: Record<string, unknown>) => {
              if (this.grant === grant) {
                if (route && single && 'x' in single && fresh.frame) {
                  mark.u = single.x / fresh.frame.width;
                  mark.v = single.y / fresh.frame.height;
                }
                grant.local.notify('cursor', mark);
              }
            }
          : undefined;
      const pending = single && pendingClick(single.action);
      if (pending) {
        stage = 'dispatch';
        // A lost transport reply must not leave a previous successful click
        // as the most recent receipt for this task.
        receipts.click = { ...pending, missingReceipt: true };
      }
      const result = await driver.act(
        dispatchTarget,
        dispatchView,
        actions,
        validate,
        display,
        route ? target : undefined,
      );
      this.check(grant);
      const status = result.status;
      const { click } = result;
      receipts = { ...(result.steps && { steps: result.steps }), ...(click && { click }) };
      const hit = actions[0];
      if (route && hit && 'x' in hit && dispatchView.frame) {
        // Private task evidence, measured in the actual child frame after rounding.
        receipts = {
          ...receipts,
          panelPoint: {
            x: (hit.x + 0.5) / dispatchView.frame.width,
            y: (hit.y + 0.5) / dispatchView.frame.height,
          },
        };
      }
      if (status === 'denied') {
        this.release();
        return { status, ...receipts };
      }
      const hint =
        result.previewWindow ??
        (result.windowChange && 'next' in result.windowChange
          ? result.windowChange.next
          : undefined);
      if (click) stage = 'settle';
      const settled =
        click && inventory && (navigate || rightClick)
          ? await settleClick(
              driver,
              target,
              inventory,
              click,
              () => this.check(grant),
              previous.panel?.target.window ?? previous.menu?.window,
              hint,
              !!result.windowChange,
            )
          : undefined;
      if (!settled && click?.transientClosed) throw Error('transient_closed');
      if (
        rightClick &&
        settled &&
        click &&
        inventory &&
        hint &&
        result.windowChange &&
        'windows' in result.windowChange &&
        result.windowChange.windows.includes(target.window) &&
        click.dispatch === 'dispatched' &&
        click.delivery === 'pointer' &&
        click.windowDelta?.opened === 1 &&
        click.windowDelta.closed === 0 &&
        !click.focusChanged &&
        !inventory.registry.some((w) => w.window_id === hint && w.is_on_screen) &&
        !inventory.accessibility.some((w) => w.window === hint) &&
        !fresh.controls.includes(' AXMenuItem')
      ) {
        await grant.local.request('release', { hideCursor: true });
        await this.validate(grant, target);
        const menu = await contextMenu(driver, target, settled, hint, await readControls());
        await this.validate(grant, target);
        click.recovered = 'context_menu';
        click.panel = 'opened';
        return {
          ...this.publish(grant, target, { controls: menu.controls }, 'sent', { menu }),
          ax: {
            change: 'full',
            partial: true,
            menu: true,
            targets: menu.targets,
            ...(item && { contextItem: item }),
          },
          ...receipts,
          steps: [{ action: 'right_click', status: 'sent' }],
          verifyEffect: true,
        };
      }
      const clickFailure = click?.axOutcomeUnknown
        ? 'ax_outcome_unknown'
        : click?.missingReceipt
          ? 'missing_receipt'
          : 'unconfirmed_dispatch';
      const recoveringWindow =
        settled &&
        click?.axOutcomeUnknown &&
        click.focusChanged &&
        result.windowChange &&
        'uncertainAX' in result.windowChange &&
        result.windowChange.uncertainAX &&
        !previous.panel &&
        !previous.menu &&
        click.windowDelta &&
        click.windowDelta.opened + click.windowDelta.closed === 1;
      if (settled && click?.dispatch === 'unknown' && !recoveringWindow) {
        // No new grant or preview on uncertain input. Only inspect the
        // original surface if it is still the sole focused target.
        if (
          !previous.panel &&
          !click.focusChanged &&
          !click.windowDelta?.opened &&
          settled.candidates.some((w) => w.window === target.window && w.focused && w.geometry)
        ) {
          await grant.local.request('release', { hideCursor: true });
          await this.validate(grant, target);
          const state = await readAX(false, true);
          if (state && previous.ax) {
            click.uiChanged = !!changed(previous, state.controls);
            click.focusChanged = previous.ax.focused !== state.focused;
          }
        }
        this.release();
        return { status: 'unknown_outcome', stage: 'dispatch', reason: clickFailure, ...receipts };
      }
      if (
        status === 'unknown_outcome' &&
        result.windowChange &&
        session &&
        inventory &&
        navigate &&
        single
      ) {
        stage = 'window_transition';
        const next = await session.follow(
          driver,
          grant.local,
          target,
          inventory,
          result.windowChange,
          dispatchTarget,
          () => this.check(grant),
          settled,
        );
        target = grant.target = next;
        grant.unconfirmed.clear();
        await this.validate(grant, target);
        // Never reuse the unsolicited preview, its rows, or the old mapping.
        // Build one complete new baseline before returning to the planner.
        const state = await readAX(true, true);
        const verify = async () => {
          await session.verify(driver, next);
          if (recoveringWindow && click)
            click.recovered = click.windowDelta?.opened ? 'window_opened' : 'window_returned';
        };
        const sent = {
          ...receipts,
          steps: [{ action: single.action, status: 'sent' }],
          verifyEffect: true,
        };
        if (usableAX(state)) {
          await verify();
          return { ...this.publishAX(grant, target, state, 'sent', true), ...sent };
        }
        grant.visualLoop = true;
        const { vision, checked, evidence } = await visualRead(await readControls(), {}, true);
        await verify();
        return {
          ...this.publish(grant, target, checked, 'sent', evidence),
          vision,
          ...sent,
        };
      }
      // Check the pasteboard version again before releasing any text to
      // the model. A copy by the user during a read voids that consent.
      if ('text' in result) await this.validate(grant, target, true);
      await grant.local.request('release', {
        hideCursor: status !== 'sent' && status !== 'executed',
      });
      const dimensions = await this.validate(grant, target);
      if (trackPanel && (status === 'sent' || status === 'executed')) {
        const next = result.previewWindow;
        if (next && visibleBefore.has(next) && next !== previous.panel?.target.window)
          throw Error('target_lost');
        const follow = route && single?.action === 'click';
        if (!next && !settled) await delay(follow ? 350 : 180);
        this.check(grant);
        panel = await findPanel(driver, target, {
          ...(previous.panel && { previous: previous.panel }),
          ...(settled && { snapshot: settled }),
          ...(next && { preview: next }),
          ...(follow && { afterClick: visibleBefore }),
        });
        if (click && panel && panel.target.window !== previous.panel?.target.window)
          click.panel = previous.panel ? 'replaced' : 'opened';
        if (panel) grant.visualLoop = true;
      }
      if (!panel && previous.ax && (status === 'sent' || status === 'executed')) {
        const state = await readAX(false, !!task && single?.action === 'click');
        if (usableAX(state)) {
          const controlsChanged = changed(previous, state.controls);
          if (click) {
            click.uiChanged = !!controlsChanged;
            click.focusChanged = !!click.focusChanged || previous.ax.focused !== state.focused;
          }
          if (controlsChanged) grant.unconfirmed.clear();
          if (status === 'sent' && (result.reobserve || !controlsChanged)) {
            for (const action of plan.actions)
              grant.unconfirmed.set(replayKey(action), action.action);
          }
          return {
            ...this.publishAX(grant, target, state, status, !!task),
            ...receipts,
            verifyEffect: true,
          };
        }
        if (task) grant.visualLoop = true;
      }
      if (grant.visualLoop && status !== 'unknown_outcome' && !trackPanel) await delay(180);
      this.check(grant);
      let after = await driver.controls(target, dimensions, visualLoop);
      this.check(grant);
      if (status === 'unknown_outcome') {
        this.release();
        return {
          status,
          window: target.name,
          controls: after.controls,
          ...(click && {
            stage: 'dispatch',
            reason: clickFailure,
          }),
          ...receipts,
          help: 'Check these controls for the effect. Do not repeat the action. Access has ended.',
        };
      }
      if (task && after.protected) throw Error('secure_input');
      // A compact Live row alone has no registry identity or focus evidence.
      // Re-enter AX mode only through the regular snapshot path.
      const nextAX =
        task && !panel && !reviewed && useAccessibility(this.task!.goal, after.controls)
          ? await readAX(false, single?.action === 'click')
          : undefined;
      const axOnly = usableAX(nextAX);
      const verification =
        grant.visualLoop &&
        !axOnly &&
        !reviewed &&
        !usesDesktop &&
        (status === 'sent' || status === 'executed')
          ? await visualRead(after, {}, true)
          : undefined;
      if (verification) after = verification.checked;
      if (click)
        click.uiChanged =
          after.controls !== fresh.controls ||
          (!!after.frame && !!fresh.frame && after.frame.digest !== fresh.frame.digest);
      if (after.controls !== fresh.controls) grant.unconfirmed.clear();
      if (status === 'sent' && (result.reobserve || after.controls === fresh.controls)) {
        for (const [i, action] of plan.actions.entries()) {
          if (
            !result.reobserve &&
            'x' in action &&
            !isDesktop(action) &&
            (route
              ? previous.panel?.digest !== verification?.evidence.panel?.digest
              : fresh.frame?.digest !== after.frame?.digest)
          )
            continue;
          if (!result.steps || result.steps[i]?.status === 'sent')
            grant.unconfirmed.set(replayKey(action), action.action);
        }
      }
      const help =
        status === 'sent'
          ? 'Input sent. Verify the effect before continuing. Do not retry uncertain input.'
          : status === 'stale_view'
            ? 'Nothing sent. Inspect the updated view.'
            : undefined;
      return {
        ...(axOnly
          ? this.publishAX(grant, target, nextAX, status, true)
          : this.publish(grant, target, after, status, {
              ...verification?.evidence,
              ...(help && { help }),
            })),
        ...(verification ? { vision: verification.vision, verifyEffect: true } : {}),
        ...(axOnly && { verifyEffect: true }),
        ...receipts,
        ...('text' in result ? { text: result.text } : {}),
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : '';
      const canNavigate =
        drive &&
        !dispatched &&
        this.epoch === epoch &&
        [
          'app_not_found',
          'no_windows',
          'ambiguous_target',
          'window_not_ready',
          'display_unavailable',
        ].includes(reason);
      this.release(!canNavigate);
      if (!dispatched && (reason === 'app_not_found' || reason === 'no_windows'))
        return {
          status: reason,
          help: canNavigate
            ? 'Check the name with list_apps, then list_windows for this app. Restore only the requested app and never guess a Dock position.'
            : 'No visible window for the requested application. Ask the user to open or restore it. Never choose an unrelated window.',
        };
      if (!dispatched && reason === 'window_not_ready')
        return {
          status: reason,
          stage,
          help: canNavigate
            ? 'No input sent. Check list_windows for the requested app and use restore_window once. Verify a fresh view before input. Stop if it remains a thumbnail.'
            : 'The window is not ready. Do not send input until the main window is visible.',
        };
      if (reason === 'clipboard_too_large') return { status: reason };
      const known = [
        'cancelled',
        'ambiguous_app',
        'ambiguous_target',
        'display_unavailable',
        'protected_app',
        'panel_restricted',
        'setup_required',
        'open_failed',
        'image',
        'ocr_failed',
        'secure_input',
        'denied',
        'unknown_outcome',
        'target_lost',
        'stale_view',
        'stopped',
        'timeout',
        'refused',
        'version',
      ];
      const status = dispatched
        ? 'unknown_outcome'
        : known.includes(reason)
          ? reason
          : 'unavailable';
      return {
        status,
        ...receipts,
        ...((stage === 'restore' || stage === 'window_transition') && { stage }),
        ...(dispatched &&
          (receipts.click || stage === 'dispatch') && {
            stage,
            reason:
              known.includes(reason) ||
              [
                'transient_closed',
                'unconfirmed_transition',
                'unstable_window',
                'window_not_ready',
                'protocol',
                'disconnected',
                'no_preview',
              ].includes(reason)
                ? reason
                : 'driver_error',
            ...(receipts.click && { click: { ...receipts.click, requiresVerification: true } }),
          }),
        ...(status === 'unavailable' && {
          stage,
          reason: ['protocol', 'disconnected', 'no_preview'].includes(reason)
            ? reason
            : 'driver_error',
        }),
      };
    } finally {
      if (this.driver !== this.grant?.driver) {
        this.driver?.stop();
        this.driver = undefined;
      } else this.driver?.discardView();
      this.busy = false;
    }
  }
}

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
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
  type Observation,
} from './actions.js';
import { DriverSetup } from './setup.js';
import { stdio, type Peer } from './stdio.js';

export { computerTool } from './actions.js';

type Call = Parameters<Parameters<PluginHostContext['tools']['register']>[1]>[0];
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();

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
  driver: (reviewedPid?: number) =>
    new Driver(
      stdio(
        executable,
        reviewedPid === undefined
          ? ['mcp', '--direct']
          : ['mcp', '--reviewed-pid', String(reviewedPid)],
        () => {},
        () => {},
      ),
      reviewedPid,
    ),
};

type Grant = {
  owner: string;
  local: Peer;
  allowRun: boolean;
  hasCursor?: boolean;
  app?: string;
  title?: string;
  target?: Target;
  unconfirmed: Set<string>;
  pending?: Observation & { token: string; expires: number };
  idle?: NodeJS.Timeout;
};

// The local chooser belongs to one trusted run. No stream or driver is kept
// open between requests. Only one outstanding control view can authorize input.
export class Computer {
  private grant: Grant | undefined;
  private driver: Driver | undefined;
  private busy = false;
  private epoch = 0;
  private phase = 'idle';
  private endedOwner: string | undefined;
  constructor(
    private setup: DriverSetup,
    private ports = native,
  ) {}

  summary() {
    return { phase: this.phase, busy: this.busy, allowRun: this.grant?.allowRun === true };
  }
  stop(endRun = true) {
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
  private async choose(
    grant: Grant,
    driver: Driver,
    options: {
      app: string | undefined;
      title: string | undefined;
      goal: boolean;
      zh: boolean;
      automatic: boolean;
    },
  ) {
    const { app, title, goal, zh, automatic } = options;
    let windows = await driver.windows();
    this.check(grant);
    if (automatic && !app && !title) {
      return {
        status: 'target_required',
        apps: [...new Set(windows.map((w) => w.app))].slice(0, 32),
        help: 'Infer the intended running app from the request and observe it by name. Do not guess.',
      };
    }
    if (app) {
      const resolve = async (activate: boolean) => {
        const { pids } = await grant.local.request('resolveApp', { app, activate });
        this.check(grant);
        if (!Array.isArray(pids) || !pids.length) throw Error('app_not_found');
        return windows.filter((w) => pids.includes(w.pid));
      };
      let matches = await resolve(false);
      if (!matches.length) {
        await resolve(true);
        // Stage Manager and Space transitions can take several frames.
        for (let attempt = 0; attempt < 8 && !matches.length; attempt++) {
          await delay(200);
          this.check(grant);
          windows = await driver.windows();
          this.check(grant);
          matches = await resolve(false);
        }
      }
      windows = matches;
      grant.app = app;
    }
    if (title) {
      const query = normalize(title);
      const exact = windows.filter((w) => normalize(w.title) === query);
      windows = exact.length ? exact : windows.filter((w) => normalize(w.title).includes(query));
      grant.title = title;
    }
    if (!windows.length) throw Error('no_windows');
    if (automatic && windows.length > 1) {
      return {
        status: 'ambiguous_target',
        candidates: windows.slice(0, 12).map((w) => ({ app: w.app, title: w.title })),
        help: 'Use a distinguishing title from the user’s request in observe. If unclear ask the user. No window was opened.',
      };
    }
    const selected = await grant.local.request(
      'start',
      { agent: true, goal, windows, zh, app, title, automatic },
      90000,
    );
    this.check(grant);
    if (selected.cancelled) throw Error('cancelled');
    const match = windows.find((w) => w.pid === selected.pid && w.window === selected.window);
    if (!match) throw Error('target_lost');
    grant.target = match;
    grant.allowRun = selected.allowRun === true;
    grant.hasCursor = selected.cursor === true;
    return match;
  }
  private check(grant: Grant) {
    if (this.grant !== grant) throw Error('stopped');
  }
  private async validate(grant: Grant, target: Target, write = false) {
    this.check(grant);
    const state = await grant.local.request('validate');
    this.check(grant);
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
  private publish(
    grant: Grant,
    target: Target,
    snapshot: ControlView,
    status: string,
    help?: string,
  ) {
    this.check(grant);
    const token = randomUUID();
    grant.pending = {
      token,
      controls: snapshot.controls,
      ...(snapshot.frame ? { frame: snapshot.frame } : {}),
      ...(snapshot.desktopFrame ? { desktopFrame: snapshot.desktopFrame } : {}),
      expires: Date.now() + 90000,
    };
    this.phase = 'ready';
    grant.idle = setTimeout(() => {
      if (this.grant === grant) this.stop();
    }, 120000);
    grant.idle.unref();
    return {
      status,
      window: target.name,
      view: token,
      controls: snapshot.controls,
      ...(snapshot.desktopFrame ? { desktopFrame: snapshot.desktopFrame } : {}),
      ...(snapshot.frame
        ? { frame: { width: snapshot.frame.width, height: snapshot.frame.height } }
        : {}),
      ...(help ? { help } : {}),
    };
  }
  async invoke(
    call: Call,
    zh: boolean,
    scope?: string,
    autoSelect = false,
    showCursor = true,
  ): Promise<JsonValue> {
    let input: ReturnType<typeof parse>;
    try {
      input = parse(call.input);
    } catch {
      return { status: 'invalid_input' };
    }
    if (input.action === 'status') {
      if (!this.busy && !this.setup.busy && this.setup.state.driver === 'loading')
        void this.setup.begin('check', zh);
      return { ...this.summary(), ...this.setup.state, configuring: this.setup.busy, autoSelect };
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
    if (this.grant && this.grant.owner !== owner) return { status: 'busy' };
    if (input.action === 'stop') {
      this.stop();
      return { status: 'stopped' };
    }
    if (this.busy || this.setup.busy) return { status: 'busy' };
    if ('view' in input && (!this.grant?.pending || this.grant.pending.token !== input.view))
      return { status: 'stale_view' };
    if (this.endedOwner === owner)
      return {
        status: 'stopped',
        help: 'Access ended for this run. Do not reopen the picker. Wait for a new user request.',
      };
    const app = input.action === 'observe' ? input.app : undefined;
    const title = input.action === 'observe' ? input.title : undefined;
    if (
      this.grant?.target &&
      ((app && app.toLowerCase() !== this.grant.app?.toLowerCase()) ||
        (title && title !== this.grant.title))
    )
      return {
        status: 'different_target',
        help: 'This run is bound to another window. Do not act on it.',
      };
    const epoch = this.epoch;
    let dispatched = false;
    let receipts: { steps?: JsonValue } = {};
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
        this.stop();
        return {
          status: 'setup_required',
          ...this.setup.state,
          help: 'Open Settings → Hi-Skydive on the Runtime Mac and check permissions.',
        };
      }
      if (!this.grant) {
        const local = this.ports.local(() => {
          if (this.grant?.local === local) this.stop();
        });
        this.grant = { owner, local, allowRun: false, unconfirmed: new Set() };
      }
      const grant = this.grant;
      clearTimeout(grant.idle);
      const previous = grant.pending;
      delete grant.pending;
      const open = async (reviewedPid?: number) => {
        const driver = (this.driver = this.ports.driver(reviewedPid));
        await driver.initialize();
        this.check(grant);
        return driver;
      };
      this.phase = grant.target ? 'reading' : 'choosing';
      const chooser = grant.target ? undefined : await open();
      const target =
        grant.target ??
        (await this.choose(grant, chooser!, {
          app,
          title,
          goal: !!origin.goalSession,
          zh,
          automatic: autoSelect && origin.trigger?.kind === 'human',
        }));
      this.check(grant);
      if ('status' in target) {
        this.stop(false);
        return target;
      }
      const plan =
        'steps' in input && previous && previous.expires > Date.now()
          ? prepareSteps(input.steps, previous)
          : undefined;
      const confirm = plan && (!grant.allowRun || plan.actions.some(needsConfirmation));
      if (plan) {
        if (plan.actions.some((a) => grant.unconfirmed.has(replayKey(a))))
          throw Error('unknown_outcome');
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
      const desktopFrame = await this.validate(grant, target, !!confirm);
      const reviewed = plan?.actions.some(foregroundLive);
      const driver = chooser ?? (await open(reviewed ? target.pid : undefined));
      await driver.select(target.pid);
      this.check(grant);
      const fresh = await driver.controls(target, desktopFrame);
      this.check(grant);
      if (previous?.controls !== fresh.controls) grant.unconfirmed.clear();
      if (input.action === 'observe') return this.publish(grant, target, fresh, 'observed');
      const usesPixels = plan?.actions.some((a) => 'x' in a && !isDesktop(a));
      const usesDesktop = plan?.actions.some(isDesktop);
      if (
        !plan ||
        !previous ||
        previous.expires <= Date.now() ||
        previous.controls !== fresh.controls ||
        (usesDesktop &&
          (previous.desktopFrame?.width !== desktopFrame?.width ||
            previous.desktopFrame?.height !== desktopFrame?.height)) ||
        (usesPixels && previous.frame?.digest !== fresh.frame?.digest)
      ) {
        if (confirm) await grant.local.request('release');
        return this.publish(
          grant,
          target,
          fresh,
          !plan && previous && previous.expires > Date.now() ? 'invalid_control' : 'stale_view',
          'Nothing sent. Decide again using these updated controls and frame dimensions.',
        );
      }
      if (!confirm) {
        const reservation = await grant.local.request('beginAction');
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
              if (this.grant === grant) grant.local.notify('cursor', mark);
            }
          : undefined;
      const result = await driver.act(target, fresh, plan.actions, validate, display);
      this.check(grant);
      const status = result.status;
      receipts = result.steps ? { steps: result.steps } : {};
      if (status === 'denied') {
        this.stop();
        return { status, ...receipts };
      }
      // Check the pasteboard version again before releasing any text to
      // the model. A copy by the user during a read voids that consent.
      if ('text' in result) await this.validate(grant, target, true);
      await grant.local.request('release', {
        hideCursor: status !== 'sent' && status !== 'executed',
      });
      const dimensions = await this.validate(grant, target);
      const after = await driver.controls(target, dimensions);
      this.check(grant);
      if (status === 'unknown_outcome') {
        this.stop();
        return {
          status,
          window: target.name,
          controls: after.controls,
          ...receipts,
          help: 'Check these controls for the effect. Do not repeat the action. Access has ended.',
        };
      }
      if (after.controls !== fresh.controls) grant.unconfirmed.clear();
      else if (status === 'sent') {
        for (const [i, action] of plan.actions.entries()) {
          if ('x' in action && !isDesktop(action) && fresh.frame?.digest !== after.frame?.digest)
            continue;
          if (!result.steps || result.steps[i]?.status === 'sent')
            grant.unconfirmed.add(replayKey(action));
        }
      }
      const help =
        status === 'sent'
          ? 'Input sent. Verify the effect before continuing. Do not retry uncertain input.'
          : status === 'stale_view'
            ? 'Nothing sent. Inspect the updated view.'
            : undefined;
      return {
        ...this.publish(grant, target, after, status, help),
        ...receipts,
        ...('text' in result ? { text: result.text } : {}),
      };
    } catch (error) {
      this.stop();
      const reason = error instanceof Error ? error.message : '';
      if (!dispatched && (reason === 'app_not_found' || reason === 'no_windows'))
        return {
          status: reason,
          help: 'No visible window for the requested application. Ask the user to open or restore it. Never choose an unrelated window.',
        };
      if (reason === 'clipboard_too_large') return { status: reason };
      const known = [
        'cancelled',
        'denied',
        'unknown_outcome',
        'target_lost',
        'stale_view',
        'stopped',
        'timeout',
        'refused',
        'version',
      ];
      return {
        status: dispatched ? 'unknown_outcome' : known.includes(reason) ? reason : 'unavailable',
        ...receipts,
      };
    } finally {
      this.driver?.stop();
      this.driver = undefined;
      this.busy = false;
    }
  }
}

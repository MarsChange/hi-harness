import { execFile, spawn } from 'node:child_process';
import { release } from 'node:os';
import { promisify } from 'node:util';
import { bundle, device, executable, nativeRoot } from './device.js';
import { builder } from './workspace.js';
import { deviceEnv, object } from './stdio.js';

export { executable };
const execute = promisify(execFile);
type Action = 'check' | 'authorize';
type SetupState = {
  driver: string;
  requiresAllApps?: boolean;
  screen?: boolean | null;
  accessibility?: boolean | null;
  guidance?: 'settings' | 'manual';
};

export function permissionState(raw: unknown) {
  const data = object(raw);
  const screen =
    typeof data.screen_recording === 'boolean'
      ? data.screen_recording && data.screen_recording_capturable !== false
      : null;
  const accessibility = typeof data.accessibility === 'boolean' ? data.accessibility : null;
  const driver =
    screen === null || accessibility === null
      ? 'unknown'
      : screen && accessibility
        ? 'available'
        : 'permissions';
  return { driver, screen, accessibility };
}

// A development build belongs to the Runtime, not a single page or assistant.
// Only the first check waits. Disabling the plugin never grants or opens a session.
let preparing: Promise<void> | undefined;
function prepare(script: string) {
  preparing ??= new Promise<void>((resolve, reject) => {
    const build = spawn(process.execPath, [script, nativeRoot], {
      stdio: ['ignore', 'inherit', 'inherit'],
      env: {
        ...deviceEnv(),
        DEVELOPER_DIR: process.env.DEVELOPER_DIR,
        HTTPS_PROXY: process.env.HTTPS_PROXY ?? process.env.https_proxy,
        NO_PROXY: process.env.NO_PROXY ?? process.env.no_proxy,
      },
    });
    build.once('error', reject);
    build.once('exit', (code) => (code === 0 ? resolve() : reject(Error('buildFailed'))));
  }).catch((error) => {
    preparing = undefined;
    throw error;
  });
  return preparing;
}

async function inspect(action: Action, zh: boolean, signal: AbortSignal): Promise<SetupState> {
  if (
    process.platform !== 'darwin' ||
    parseInt(release(), 10) < 23 ||
    !['arm64', 'x64'].includes(process.arch)
  )
    return { driver: 'unsupported' };
  if (builder) {
    try {
      await prepare(builder);
    } catch {
      return { driver: 'buildFailed' };
    }
    signal.throwIfAborted();
  }
  const command = async (path: string, args: string[], timeout = 10000) =>
    (
      await execute(path, args, { env: deviceEnv(), signal, timeout, maxBuffer: 65536 })
    ).stdout.trim();
  try {
    await command('/usr/bin/codesign', [
      '--verify',
      '--deep',
      '--strict',
      '-R',
      '=identifier "dev.hh.hi-skydive"',
      bundle,
    ]);
    await command('/usr/bin/codesign', [
      '--verify',
      '--strict',
      '-R',
      '=identifier "dev.hh.hi-skydive-device"',
      device,
    ]);
  } catch {
    if (builder) preparing = undefined;
    return { driver: 'unavailable' };
  }
  async function status() {
    const result = object(JSON.parse(await command(executable, ['permissions', 'status'])));
    if (
      result.driver !== 'hi-skydive' ||
      result.version !== '0.86.0' ||
      result.revision !== 'c0d4b49c851fc27859d9ecf39e6e3782900fb264'
    )
      return { driver: 'version' };
    const [major, minor] = release().split('.').map(Number);
    const scoped = (major ?? 0) > 27 || (major === 27 && (minor ?? 0) >= 3);
    if (
      result.accessibility_scope !== 'all_apps' &&
      (scoped || result.accessibility_scope !== 'legacy')
    )
      return { driver: 'version' };
    return {
      ...permissionState(result),
      requiresAllApps: result.accessibility_scope === 'all_apps',
    };
  }
  return action === 'authorize' ? authorizePermission(zh, status, command) : status();
}

export async function authorizePermission(
  zh: boolean,
  status: () => Promise<SetupState>,
  command: (file: string, args: string[], timeout?: number) => Promise<string>,
): Promise<SetupState> {
  const current = await status();
  if (current.driver !== 'permissions') return current;
  const key = current.accessibility ? 'screen' : 'accessibility';
  const answer = await command(device, ['--confirm-permission', key, zh ? 'zh' : 'en'], 120000);
  if (answer !== 'approved') return current;
  await command(executable, ['permissions', 'request', key], 120000);
  // macOS can cache permission probes. Recheck from a fresh driver process.
  const after = await status();
  if (after.driver !== 'permissions' || after[key] !== false) return after;
  const pane = key === 'accessibility' ? 'Privacy_Accessibility' : 'Privacy_ScreenCapture';
  try {
    await command('/usr/bin/open', [
      'x-apple.systempreferences:com.apple.preference.security?' + pane,
    ]);
    return { ...after, guidance: 'settings' };
  } catch {
    return { ...after, guidance: 'manual' };
  }
}

export class DriverSetup {
  state: SetupState = {
    driver: 'loading',
  };
  private task: Promise<void> | undefined;
  constructor(
    private signal: AbortSignal,
    private run = inspect,
  ) {}
  get busy() {
    return !!this.task;
  }
  begin(action: Action, zh: boolean) {
    if (this.task || this.signal.aborted) return;
    if (action === 'authorize' && this.state.driver !== 'permissions') return;
    if (action === 'authorize') this.state = { driver: 'authorizing' };
    else if (this.state.driver !== 'permissions')
      this.state = { driver: builder && !preparing ? 'building' : 'loading' };
    this.task = this.run(action, zh, this.signal)
      .then((state) => {
        if (!this.signal.aborted) this.state = state;
      })
      .catch(() => {
        this.state = { driver: 'checkFailed' };
      })
      .finally(() => {
        this.task = undefined;
      });
    return this.task;
  }
}

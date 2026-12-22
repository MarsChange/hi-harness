import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { hostname } from 'node:os';
import { promisify } from 'node:util';
import type { NativeCliActionResult, NativeCliSetupStatus } from '@hi-harness/contracts';
import { withPrivateTempDirectory } from '@hi-harness/fs';
import { localHarnessEnvironment } from '../launch/environment.js';

const exec = promisify(execFile);
type Entry = { command: string; args: string[] };

function terminateChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(force);
      resolve();
    };
    child.once('close', done);
    child.kill();
    const force = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 1000);
    force.unref();
  });
}

export function createQoderCnSetupManager(options: {
  discover(): Promise<Entry | undefined>;
  localRuntime: boolean;
  invalidate(): Promise<void>;
}) {
  let pending: { id: number; cancel(): Promise<void>; done: Promise<void> } | undefined;
  let generation = 0;
  let disposed = false;
  let lastSignedIn: boolean | undefined;

  function runStatus(entry: Entry) {
    return withPrivateTempDirectory(async (cwd) => {
      const { stdout } = await exec(entry.command, [...entry.args, 'status', '-o', 'json'], {
        cwd,
        env: await localHarnessEnvironment(),
        windowsHide: true,
        timeout: 10_000,
        maxBuffer: 65536,
      });
      return stdout;
    });
  }

  function startLoginProcess(entry: Entry, id: number) {
    let child: ChildProcess | undefined;
    let aborted = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = async () => {
      aborted = true;
      clearTimeout(timer);
      if (child) await terminateChild(child);
    };
    const done = withPrivateTempDirectory(async (cwd) => {
      const env = await localHarnessEnvironment();
      if (aborted || disposed) return;
      // Discard stdout/stderr so login output can never hit maxBuffer or leak URLs.
      const proc = spawn(entry.command, [...entry.args, 'login'], {
        cwd,
        env,
        windowsHide: true,
        stdio: 'ignore',
      });
      child = proc;
      timer = setTimeout(() => {
        aborted = true;
        void terminateChild(proc);
      }, 300_000);
      timer.unref();
      if (aborted || disposed) {
        await terminateChild(proc);
        return;
      }
      const [code] = await once(proc, 'close');
      clearTimeout(timer);
      if (!aborted && !disposed && code === 0) await options.invalidate();
    })
      .catch(() => {
        // The next status probe reports a failed or cancelled login.
      })
      .finally(() => {
        clearTimeout(timer);
        if (pending?.id === id) pending = undefined;
      });
    return { id, cancel, done };
  }

  // The CLI opens the browser. Its output may contain a one-time URL or
  // account details, so only the login boolean crosses the Gateway.
  async function status(entry?: Entry): Promise<NativeCliSetupStatus> {
    const local = options.localRuntime && !disposed;
    const cli = local ? (entry ?? (await options.discover())) : undefined;
    let signedIn = false;
    if (cli && !pending) {
      try {
        signedIn = JSON.parse(await runStatus(cli))?.logged_in === true;
      } catch {
        signedIn = false;
      }
      if (lastSignedIn !== undefined && lastSignedIn !== signedIn) {
        await options.invalidate().catch(() => {});
      }
      lastSignedIn = signedIn;
    }
    return {
      kind: 'qodercn',
      installed: !!cli,
      localRuntime: local,
      canManage: local,
      actionPending: !!pending,
      providerConfigured: signedIn,
      modelReady: signedIn,
      host: local ? hostname() : '',
      user: '',
    };
  }

  async function start(): Promise<NativeCliActionResult> {
    const startedGeneration = generation;
    const entry = options.localRuntime && !disposed ? await options.discover() : undefined;
    const setup = await status(entry);
    if (!entry || disposed) return { status: 'failed', setup };
    if (startedGeneration !== generation) return { status: 'cancelled', setup };
    if (setup.modelReady) {
      await options.invalidate();
      return { status: 'completed', setup };
    }
    if (!pending) {
      pending = startLoginProcess(entry, ++generation);
    }
    return { status: 'started', setup: { ...setup, actionPending: true } };
  }

  async function stop() {
    generation++;
    const current = pending;
    if (!current) return;
    await current.cancel();
    await current.done;
  }
  return {
    status: () => status(),
    start,
    async cancel(): Promise<NativeCliActionResult> {
      await stop();
      await options.invalidate().catch(() => {});
      return { status: 'cancelled', setup: await status() };
    },
    async dispose() {
      disposed = true;
      await stop();
    },
  };
}

import { spawn } from 'node:child_process';

export type Fields = Record<string, unknown>;
export function object(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('protocol');
  return value as Fields;
}
export function positive(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0)
    throw Error('protocol');
  return value;
}

type Progress = (event: Fields) => void;
export interface Peer {
  request(method: string, params?: Fields, timeout?: number, progress?: Progress): Promise<Fields>;
  notify(method: string, params?: Fields): void;
  close(): void;
}

export function deviceEnv() {
  return {
    HOME: process.env.HOME,
    USER: process.env.USER,
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    TMPDIR: process.env.TMPDIR,
    LANG: 'en_US.UTF-8',
    CUA_TELEMETRY: '0',
  };
}

// One connection per grant. Stop can overtake a command waiting for a receipt.
export function stdio(
  file: string,
  args: string[],
  event: (message: Fields) => void,
  lost: () => void,
): Peer {
  // The macOS driver relaunches under its own privacy identity. Its launcher
  // and worker must stop together, including during a blocked MCP request.
  const group = process.platform === 'darwin' && (args[0] === 'mcp' || args[0] === 'surface');
  const child = spawn(file, args, {
    detached: group,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: deviceEnv(),
  });
  let surfaceAnswered = false,
    closed = false,
    sequence = 0,
    buffer = '';
  const pending = new Map<
    number,
    { finish: (value: Fields) => void; fail: (reason: string) => void; progress?: Progress }
  >();
  function terminate(signal: NodeJS.Signals) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (!group || !child.pid) return child.kill(signal);
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  }
  function close() {
    if (closed) return;
    closed = true;
    for (const call of pending.values()) call.fail('disconnected');
    child.stdin.destroy();
    // The one-shot helper exits immediately after writing its answer. Killing
    // the exiting process group can race macOS teardown and lose a valid reply.
    if (!surfaceAnswered) terminate('SIGTERM');
    if (child.exitCode !== null || child.signalCode !== null) return;
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) terminate('SIGKILL');
    }, 1000);
    timer.unref();
    child.once('exit', () => clearTimeout(timer));
  }
  function disconnect() {
    if (closed) return;
    close();
    lost();
  }
  child.on('error', disconnect);
  // The one-shot surface bridge may exit before Node drains its image pipe.
  child.once(args[0] === 'surface' ? 'close' : 'exit', disconnect);
  child.stdin.on('error', disconnect);
  child.stdout.on('error', disconnect);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    if (closed) return;
    try {
      buffer += chunk;
      if (buffer.length > 6 * 1024 * 1024) throw Error('oversize');
      let newline;
      while (!closed && (newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const message = object(JSON.parse(line));
        if (message.id === undefined) {
          if (message.method === 'notifications/progress') {
            const update = object(message.params);
            if (typeof update.progressToken === 'number')
              pending.get(update.progressToken)?.progress?.(update);
            continue;
          }
          event(message);
          continue;
        }
        const call = pending.get(positive(message.id));
        if (!call) continue;
        if (args[0] === 'surface') surfaceAnswered = true;
        if (message.error)
          call.fail(object(message.error).code === -32002 ? 'no_preview' : 'refused');
        else call.finish(object(message.result));
      }
    } catch {
      disconnect();
    }
  });
  function send(method: string, params: Fields, id?: number) {
    if (closed) throw Error('disconnected');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  }
  return {
    close,
    notify(method, params = {}) {
      send(method, params);
    },
    request(method, params = {}, timeout = 12000, progress) {
      return new Promise((resolve, reject) => {
        if (closed || pending.size >= 6) throw Error('disconnected');
        const id = ++sequence;
        const timer = setTimeout(() => {
          pending.get(id)?.fail('timeout');
          disconnect();
        }, timeout);
        function done() {
          pending.delete(id);
          clearTimeout(timer);
        }
        pending.set(id, {
          ...(progress ? { progress } : {}),
          finish(value) {
            done();
            resolve(value);
          },
          fail(reason) {
            done();
            reject(Error(reason));
          },
        });
        send(method, progress ? { ...params, _meta: { progressToken: id } } : params, id);
      });
    },
  };
}

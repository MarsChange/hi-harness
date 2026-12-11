import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { ApplicationError, type OpenCodeSetupStatus } from '@hi-harness/contracts';
import { z } from 'zod';
import type { createHarnessInstallations } from './harness-tools.js';
export function openCodePaths(root: string): Record<string, string> {
  return {
    HOME: root,
    ...(process.platform === 'win32' && {
      USERPROFILE: root,
      APPDATA: join(root, 'AppData/Roaming'),
      LOCALAPPDATA: join(root, 'AppData/Local'),
    }),
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_CACHE_HOME: join(root, 'cache'),
  };
}

export async function openCodeLoginStatus(
  root: string,
  installations: ReturnType<typeof createHarnessInstallations>,
  signal: AbortSignal,
): Promise<OpenCodeSetupStatus> {
  const tool = await installations.discover('opencode', false, signal, 2);
  if (!tool?.version?.startsWith('2.'))
    throw new ApplicationError('unavailable', 'OpenCode 2 is unavailable');
  const paths = openCodePaths(root);
  const { stdout } = await promisify(execFile)(
    tool.command,
    [...tool.args, 'auth', 'list', '--format', 'json', '--standalone'],
    {
      env: { ...process.env, ...paths },
      signal,
      timeout: 15000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    },
  ).catch(() => {
    throw new ApplicationError('unavailable', 'OpenCode login status is unavailable');
  });
  const accounts = z.array(z.unknown()).parse(JSON.parse(stdout));
  const args = [tool.command, ...tool.args, 'auth', 'login', '--standalone'];
  const quote = (value: string) =>
    "'" + value.replaceAll("'", process.platform === 'win32' ? "''" : "'\\''") + "'";
  const entries = Object.entries(paths);
  const command =
    process.platform === 'win32'
      ? '& (Get-Process -Id $PID).Path -NoProfile -Command ' +
        quote(
          entries.map(([key, value]) => '$env:' + key + '=' + quote(value)).join('; ') +
            '; & ' +
            args.map(quote).join(' '),
        )
      : 'env ' +
        [...entries.map(([key, value]) => key + '=' + value), ...args].map(quote).join(' ');
  return { hasCredentials: accounts.length > 0, command };
}

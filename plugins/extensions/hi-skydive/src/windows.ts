import { setTimeout as delay } from 'node:timers/promises';
import type { Driver, Target } from './driver.js';
import type { Fields, Peer } from './stdio.js';

type WindowRow = Awaited<ReturnType<Driver['windows']>>[number];
type Candidate = WindowRow & {
  focused?: boolean;
  main?: boolean;
  ax?: boolean;
  geometry: string;
};
type Selection = {
  app?: string | undefined;
  title?: string | undefined;
  automatic: boolean;
  open?: boolean;
  navigate?: 'open_app' | 'focus_window' | 'restore_window' | undefined;
  drive?: boolean;
  restore: boolean;
  zh: boolean;
  previous?: Target;
};

export const normalize = (s: string) =>
  s.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();

export function matchTitle<T extends WindowRow>(windows: T[], title: string) {
  const query = normalize(title);
  const exact = windows.filter((w) => normalize(w.title) === query);
  return exact.length ? exact : windows.filter((w) => normalize(w.title).includes(query));
}

function matching<T extends WindowRow>(rows: T[], { title, previous, navigate }: Selection) {
  if (previous) return rows.filter((w) => w.pid === previous.pid && w.window === previous.window);
  if (!title) return rows;
  return navigate
    ? rows.filter((w) => normalize(w.title) === normalize(title))
    : matchTitle(rows, title);
}

function ambiguous(windows: WindowRow[]) {
  return {
    status: 'ambiguous_target',
    candidates: windows.slice(0, 12).map((w) => ({ app: w.app, title: w.title })),
    help: 'Use a distinguishing title from the user’s request. If unclear ask the user.',
  };
}

// Passive watches and callers without Drive only use the visible inventory.
async function visible(
  driver: Driver,
  pid: number,
  state: Fields,
  restoring: boolean,
): Promise<Candidate[]> {
  const sizes = state.sizes as Record<string, unknown> | undefined;
  const thumbnails = state.thumbnails;
  return (await driver.windows())
    .filter((w) => w.pid === pid)
    .map((w) => {
      const size = sizes?.[w.window];
      const compact =
        (Array.isArray(thumbnails) && thumbnails.includes(w.window)) ||
        (restoring && Array.isArray(size) && Number(size[0]) <= 320 && Number(size[1]) <= 320);
      return { ...w, geometry: compact ? '' : JSON.stringify(size ?? w.window) };
    });
}

export async function selectWindows(
  driver: Driver,
  local: Peer,
  options: Selection,
  check: () => void,
) {
  const { app, title, previous, automatic, zh, navigate } = options;
  if (!app) {
    const rows = matching(await driver.windows(), options);
    check();
    if (automatic && !title)
      return {
        status: 'target_required',
        apps: [...new Set(rows.map((w) => w.app))].slice(0, 32),
        help: 'Use the running app or title from the user’s request. Do not guess.',
      };
    if (!rows.length) throw Error(previous ? 'target_lost' : 'no_windows');
    return automatic && rows.length > 1 ? ambiguous(rows) : rows;
  }

  const resume = previous && options.drive && previous.bundle && options.restore;
  const restore = options.restore && (!previous || !!resume);
  const inventory = restore && options.drive === true;
  const open = restore && !previous && options.open === true;
  const resolve = async (activate: boolean, launch = false, pid?: number) => {
    // resolveApp is a discovery operation and is illegal on a bound device.
    const state = resume
      ? await local.request('boundApp', {
          pid: previous.pid,
          window: previous.window,
          bundle: previous.bundle,
          activate,
        })
      : await local.request(
          'resolveApp',
          {
            app,
            activate,
            pid,
            inventory,
            ...(launch ? { open: true, automatic: automatic && inventory, zh } : {}),
          },
          launch ? 90000 : 12000,
        );
    check();
    if (state.cancelled) throw Error('cancelled');
    if (typeof state.error === 'string') throw Error(state.error);
    const pids = state.pids;
    if (
      !Array.isArray(pids) ||
      !pids.length ||
      !pids.every((p) => Number.isSafeInteger(p) && p > 0)
    )
      throw Error(pid ? 'target_lost' : 'app_not_found');
    if (pid && (pids.length !== 1 || pids[0] !== pid)) throw Error('target_lost');
    if (pids.length !== 1) throw Error('ambiguous_app');
    return { state, pid: pids[0] as number };
  };

  const initial = await resolve(open, open, resume ? previous.pid : undefined);
  const { pid } = initial;
  let state = initial.state;
  const bundle = state.bundle;
  const scoped = inventory && typeof bundle === 'string';
  if (resume && bundle !== previous.bundle) throw Error('target_lost');
  let pinned = previous?.window;
  let raised = false;
  // A hidden process can expose an empty AXWindows list even when CG
  // still reports all of its documents. Unhide it before ranking them.
  const unhide = scoped && state.hidden === true;
  const refresh = async () => {
    await delay(150);
    check();
    state = (await resolve(false, false, pid)).state;
    if (state.bundle !== bundle) throw Error('target_lost');
  };
  if (unhide) {
    await resolve(true, false, pid);
    await refresh();
  }
  let last = '';
  let reopened = state.launched === true;
  let awaitingFocus = false;
  const deadline = Date.now() + 5000;
  for (;;) {
    const all: Candidate[] = scoped
      ? await driver.applicationWindows(pid, bundle, app)
      : await visible(driver, pid, state, open || !!navigate || raised);
    check();
    let rows = matching(all, options);
    if (resume && (!rows.length || all.some((w) => w.focused && w.window !== pinned)))
      throw Error('target_lost');
    if (!restore) {
      if (!rows.length) throw Error(previous ? 'target_lost' : 'no_windows');
      return rows;
    }
    // Explicit titles always win. Focus is local to the requested process,
    // independent of the app the user is currently interacting with.
    if (automatic && !title && rows.length > 1) {
      const preferred = rows.find((w) => w.focused) ?? rows.find((w) => w.main);
      if (preferred) rows = [preferred];
      else if (scoped && !previous && !pinned && (open || navigate)) {
        // An inactive app can expose only CG placeholders until macOS
        // reopens it. Resolve the same process once, then wait for AX.
        // Never pick a document by area, title order or z-order.
        if (!awaitingFocus && !reopened && rows.every((w) => !w.ax)) {
          await resolve(true, open, pid);
          reopened = open;
          raised = !open;
          awaitingFocus = true;
        }
        if (awaitingFocus && Date.now() < deadline) {
          await refresh();
          continue;
        }
      }
    }
    if (pinned && rows.length && (rows.length !== 1 || rows[0]?.window !== pinned))
      throw Error('target_lost');
    if (rows.length > 1) {
      if (automatic) return ambiguous(rows);
      const choices = rows.filter((w) => w.geometry);
      if (choices.length && !state.hidden) return choices;
    }
    const target = rows.length === 1 ? rows[0] : undefined;
    if (target) pinned = target.window;
    const needsFocus = !!navigate || open || raised || unhide;
    const otherFocus = all.some((w) => w.focused && w.window !== pinned);
    const ready =
      target?.geometry && !state.hidden && !(needsFocus && (state.active === false || otherFocus));
    if (ready && ((!scoped && !needsFocus) || last === target.geometry)) return [target];
    if (Date.now() >= deadline)
      throw Error(!pinned ? 'no_windows' : !target ? 'target_lost' : 'window_not_ready');
    last = ready ? target.geometry : '';

    if (scoped && open && !all.length && !reopened && !pinned) {
      // A running application can have closed its last window.
      reopened = true;
      await resolve(true, true, pid);
    } else if (!raised && target?.ax && scoped && (!ready || (needsFocus && !target.focused))) {
      const result = await driver.surface('restore', { pid, bundle, window: target.window });
      check();
      if (typeof result.error === 'string') throw Error(result.error);
      if (result.pid !== pid || result.window !== target.window) throw Error('target_lost');
      raised = true;
      last = '';
    } else if (
      !raised &&
      !ready &&
      !reopened &&
      (!open || scoped) &&
      (!all.length || rows.length)
    ) {
      await resolve(true, false, pid);
      raised = true;
    } else if (!target && !needsFocus && !rows.length) {
      throw Error('no_windows');
    }
    await refresh();
  }
}

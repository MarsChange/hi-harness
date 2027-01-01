import { setTimeout as delay } from 'node:timers/promises';
import type { Action } from './actions.js';
import type { Driver, Target } from './driver.js';
import type { ClickReceipt, WindowChange } from './receipts.js';
import { positive, type Peer } from './stdio.js';

export type Inventory = Awaited<ReturnType<Driver['applicationInventory']>>;
type Window = Inventory['candidates'][number];

function ids(inventory: Inventory) {
  return new Set([
    ...inventory.registry.map((w) => positive(w.window_id)),
    ...inventory.accessibility.map((w) => positive(w.window)),
  ]);
}

function visible(inventory: Inventory) {
  return inventory.registry.filter(
    (w) =>
      w.is_on_screen === true &&
      w.on_current_space !== false &&
      w.minimized !== true &&
      !w.kind &&
      typeof w.layer === 'number' &&
      w.layer >= 0,
  );
}

function focus(inventory: Inventory) {
  return inventory.accessibility
    .filter((w) => w.focused)
    .map((w) => positive(w.window))
    .sort()
    .join(',');
}

// Sample only window metadata under the existing writer reservation. A brief
// popup can appear and vanish before the final preview. Preserve that edge,
// but never treat a sample, title, or focus change as a new input grant.
export async function settleClick(
  driver: Driver,
  from: Target,
  before: Inventory,
  click: ClickReceipt,
  check: () => void,
  panel?: number,
  preview?: number,
  transition = false,
) {
  if (!from.bundle) throw Error('target_lost');
  const prior = ids(before);
  const initial = new Set(visible(before).map((w) => positive(w.window_id)));
  const opened = new Set<number>();
  const documents = new Set<number>();
  if (preview && !prior.has(preview)) opened.add(preview);
  let previous: string | undefined;
  const initialFocus = focus(before);
  // Fast path for an unchanged window. Allow longer for menu dismissal,
  // replacement pickers and document animations. No model or pixel reads.
  let waited = 0;
  for (const ms of [0, 70, 110, 180, 140, 160]) {
    waited += ms;
    if (ms) await delay(ms);
    check();
    const after = await driver.applicationInventory(from.pid, from.bundle, from.name);
    check();
    const rows = visible(after);
    const current = new Set(rows.map((w) => positive(w.window_id)));
    for (const id of current) if (!initial.has(id)) opened.add(id);
    for (const w of after.candidates)
      if (w.ax && !prior.has(w.window) && current.has(w.window)) documents.add(w.window);
    const closed = [...initial, ...opened].filter((id) => !current.has(id));
    const focused = focus(after);
    click.windowDelta = { opened: opened.size, closed: closed.length };
    click.focusChanged = initialFocus !== focused;
    if (panel && !current.has(panel)) click.panel = 'closed';
    if (documents.size > 1) throw Error('ambiguous_target');
    const relevant = (id: unknown) =>
      id === from.window || id === panel || opened.has(positive(id));
    const signature = JSON.stringify([
      focused,
      rows
        .filter((w) => relevant(w.window_id))
        .map((w) => JSON.stringify([w.window_id, w.layer, w.parent_window_id, w.bounds]))
        .sort(),
      after.accessibility
        .filter((w) => relevant(w.window))
        .map((w) => JSON.stringify([w.window, w.standard, w.main, w.width, w.height]))
        .sort(),
    ]);
    // A second document may arrive after the first one has finished its
    // animation. Require an additional sample before moving the writer.
    const minimum = documents.size
      ? 500
      : panel || opened.size || click.transientClosed
        ? 360
        : 180;
    if (signature === previous && waited >= minimum) {
      if (
        closed.some((id) => opened.has(id)) ||
        (click.transientClosed && !opened.size && !panel)
      ) {
        click.panel = 'dismissed';
        throw Error('transient_closed');
      }
      // Late documents missing a completed Live transition must not
      // redirect input or leave the parent available for a second click.
      if (documents.size && !transition && click.dispatch !== 'unknown')
        throw Error('unconfirmed_transition');
      return after;
    }
    previous = signature;
  }
  throw Error('unstable_window');
}

function focused(inventory: Inventory, id: number) {
  const matches = inventory.candidates.filter((w) => w.window === id);
  const target = matches[0];
  const row = inventory.registry.find((w) => w.window_id === id);
  const ax = inventory.accessibility.find((w) => w.window === id);
  if (
    matches.length !== 1 ||
    !target?.ax ||
    !target.focused ||
    !target.main ||
    !target.geometry ||
    row?.layer !== 0 ||
    row.parent_window_id != null ||
    typeof ax?.width !== 'number' ||
    typeof ax.height !== 'number' ||
    inventory.accessibility.some((w) => w !== ax && (w.focused || w.main))
  )
    throw Error('target_lost');
  return target;
}

export function canNavigateWindow(action: Action) {
  return (
    action.action === 'click' ||
    action.action === 'double_click' ||
    (action.action === 'key' && (action.key === 'enter' || action.key === 'escape'))
  );
}

// The application is fixed at selection. Only a completed action can change
// the active window. Keep IDs for return, never old frames or AX snapshots.
export class WindowSession {
  readonly #path: number[];
  generation = 1;
  constructor(
    private readonly pid: number,
    private readonly bundle: string,
    root: number,
  ) {
    this.#path = [root];
  }

  get inChild() {
    return this.#path.length > 1;
  }

  async inventory(driver: Driver, active: Target, focus = active.window) {
    if (
      active.pid !== this.pid ||
      active.bundle !== this.bundle ||
      active.window !== this.#path.at(-1)
    )
      throw Error('target_lost');
    const current = await driver.applicationInventory(this.pid, this.bundle, active.name);
    if (current.accessibility.some((w) => w.focused && w.window !== focus))
      throw Error('target_lost');
    if (this.generation > 1 && !current.accessibility.some((w) => w.window === focus && w.focused))
      throw Error('target_lost');
    return current;
  }

  async follow(
    driver: Driver,
    local: Peer,
    from: Target,
    before: Inventory,
    change: WindowChange,
    dispatch: Target,
    check: () => void,
    settled?: Inventory,
  ): Promise<Window> {
    const { pid, bundle, window } = from;
    const prior = ids(before);
    const root = before.candidates.find((w) => w.window === window);
    if (
      pid !== this.pid ||
      bundle !== this.bundle ||
      window !== this.#path.at(-1) ||
      !root?.ax ||
      !root.geometry ||
      !root.main ||
      !root.focused ||
      !prior.has(dispatch.window)
    )
      throw Error('target_lost');

    // An unavailable preview carries no target. Wait out the initial
    // animation and require a unique ID delta in the fresh app inventory.
    const missing = 'previewUnavailable' in change;
    if (missing && !settled) await delay(150);
    check();
    const after = settled ?? (await driver.applicationInventory(pid, bundle, from.name));
    check();
    const current = ids(after);
    const returning = !current.has(window);
    const listed = missing ? [...current] : change.windows;
    const opened = listed.filter((id) => !prior.has(id));
    const next = returning
      ? this.#path.at(-2)
      : missing || (change.uncertainAX && change.next === undefined)
        ? opened[0]
        : change.next;
    if (
      !next ||
      !listed.includes(next) ||
      listed.includes(window) === returning ||
      (!missing && change.next !== undefined && change.next !== next)
    )
      throw Error('target_lost');
    if (
      returning
        ? dispatch.window !== window || !prior.has(next) || opened.length > 0
        : opened.length !== 1 || opened[0] !== next || this.#path.includes(next)
    )
      throw Error('ambiguous_target');
    const target = focused(after, next);
    if (
      (dispatch.window !== window && current.has(dispatch.window)) ||
      after.candidates.some((w) => w.window !== next && !prior.has(w.window)) ||
      this.#path.slice(0, -1).some((id) => !current.has(id))
    )
      throw Error('target_lost');

    // The native helper checks process lifetime and CG membership under
    // the original writer lock. A transition consumes that reservation.
    const bound = await local.request('followWindow', { pid, bundle, window, next, returning });
    check();
    if (
      bound.pid !== pid ||
      bound.bundle !== bundle ||
      bound.window !== next ||
      bound.generation !== this.generation + 1
    )
      throw Error('target_lost');
    if (returning) this.#path.pop();
    else this.#path.push(next);
    this.generation++;
    driver.discardView();
    driver.resetAX();
    return target;
  }

  async verify(driver: Driver, active: Window) {
    const current = focused(await this.inventory(driver, active), active.window);
    if (current.geometry !== active.geometry) throw Error('window_not_ready');
  }
}

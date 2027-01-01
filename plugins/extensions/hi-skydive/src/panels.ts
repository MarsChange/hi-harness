import { controlRows, type Action, type Observation } from './actions.js';
import { listItems } from './ax.js';
import type { Inventory } from './window-session.js';
import { bounds, localBounds } from './ax-targets.js';
import type { ControlView, Driver, Target } from './driver.js';
import { object, positive, type Fields, type Peer } from './stdio.js';
import { normalize } from './windows.js';

// A menu can obscure or remove the originating row. Retain only its visible
// label for review when the dispatched pixel hits one unambiguous list item.
export async function contextItem(
  driver: Driver,
  target: Target,
  view: ControlView,
  action: Action,
) {
  const size = target.windowSize,
    frame = view.frame;
  if (
    action.action !== 'right_click' ||
    !('x' in action) ||
    action.scope ||
    !size ||
    !frame ||
    view.protected
  )
    return;
  const items = listItems(view.controls).filter((item) => item.label);
  if (!items.length) return;
  const roots = controlRows(view.controls).filter((line) => /^\[\d+\] AXWindow\b/.test(line));
  if (roots.length !== 1) return;
  const lookup = await driver.menuElements(target, view);
  const root = lookup?.(Number(roots[0]!.split(']')[0]!.slice(1)));
  if (!lookup || !root) return;
  const sx = size.width / frame.width,
    sy = size.height / frame.height;
  const hits = items.filter(({ row }) => {
    const el = lookup(row);
    if (!el || el.hidden || el.enabled === false) return false;
    const rect = localBounds(target, root, el);
    return (
      rect &&
      action.x * sx >= rect.x &&
      (action.x + 1) * sx <= rect.x + rect.w &&
      action.y * sy >= rect.y &&
      (action.y + 1) * sy <= rect.y + rect.h
    );
  });
  if (hits.length === 1) return hits[0]!.label;
}

// A native context menu can extend outside its owner. WindowServer draws
// the popup, while the actionable AXMenu lives inside the original window.
// Keep the parent binding and expose only the menu's enabled direct children.
export async function contextMenu(
  driver: Driver,
  parent: Target,
  inventory: Inventory,
  window: number,
  view: ControlView,
) {
  const owner = inventory.candidates.find((w) => w.window === parent.window);
  const popup = inventory.registry.find((w) => w.window_id === window);
  if (
    !owner?.ax ||
    !owner.focused ||
    !owner.main ||
    !owner.geometry ||
    inventory.accessibility.some(
      (w) => (w.focused && w.window !== parent.window) || (w.window === window && w.standard),
    ) ||
    !popup ||
    !visible(popup) ||
    popup.kind ||
    typeof popup.layer !== 'number' ||
    popup.layer <= 0 ||
    (popup.parent_window_id != null && popup.parent_window_id !== parent.window) ||
    view.protected
  )
    throw Error('target_lost');
  const rows = controlRows(view.controls);
  const menus = rows.filter((r) => /^\[\d+\] AXMenu\b/.test(r));
  if (menus.length !== 1) throw Error('ambiguous_target');
  const lookup = await driver.menuElements(parent, view);
  const root = Number(menus[0]!.split(']')[0]!.slice(1));
  const menu = lookup?.(root);
  const { x, y, width, height } = object(popup.bounds);
  const rect = bounds(menu?.frame);
  if (
    !menu ||
    menu.role !== 'AXMenu' ||
    menu.hidden ||
    menu.enabled === false ||
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !rect ||
    rect.x < x - 1 ||
    rect.y < y - 1 ||
    rect.x + rect.w > x + width + 1 ||
    rect.y + rect.h > y + height + 1
  )
    throw Error('target_lost');
  const lines = rows.filter((r) => /^\[\d+\] AXMenuItem\b/.test(r));
  const targets = lines.flatMap((line) => {
    const row = Number(line.split(']')[0]!.slice(1));
    const el = lookup?.(row);
    if (!el || el.role !== 'AXMenuItem' || el.parent_index !== root) throw Error('target_lost');
    const label = el.label || el.title;
    if (
      el.enabled !== true ||
      el.hidden ||
      !Array.isArray(el.actions) ||
      !el.actions.includes('AXPress') ||
      typeof label !== 'string' ||
      !normalize(label)
    )
      return [];
    return [{ row, names: [normalize(label)] }];
  });
  if (!targets.length) throw Error('panel_restricted');
  const controls = [menus[0], ...lines].join('\n');
  return {
    window,
    controls,
    targets,
    identity: JSON.stringify([
      owner.geometry,
      window,
      x,
      y,
      width,
      height,
      rect,
      controls,
      targets,
    ]),
  };
}
export type ContextMenu = Awaited<ReturnType<typeof contextMenu>>;

export type Panel = {
  target: Target;
  geometry: string;
  focused: boolean;
  rect: { x: number; y: number; width: number; height: number };
};
export type PanelView = Panel & { digest: string; controls: string; panelOnly?: true };

function visible(row: Fields) {
  return row.is_on_screen === true && row.on_current_space !== false && row.minimized !== true;
}

// This is a candidate, never a grant. The caller also requires a transition
// caused by this task. Floating palettes and other documents are not targets.
export async function findPanel(
  driver: Driver,
  parent: Target,
  options: {
    previous?: Panel;
    preview?: number;
    inventory?: Set<number>;
    snapshot?: Inventory;
    afterClick?: Set<number>;
  } = {},
): Promise<Panel | undefined> {
  const { previous, preview, inventory, afterClick } = options;
  const expected = previous?.target.window ?? preview;
  const { pid, bundle, windowSize } = parent;
  if (!bundle || !windowSize) return;
  const rows = options.snapshot?.registry ?? (await driver.registryWindows(pid));
  // Some menus close before an attached picker becomes key. A new
  // untitled nonstandard window must replace and overlap that exact menu.
  const replaced =
    previous &&
    !previous.focused &&
    afterClick &&
    !rows.some((w) => w.window_id === expected && visible(w));
  const floating = rows.filter((w) => {
    if (!visible(w) || w.window_id === parent.window) return false;
    inventory?.add(positive(w.window_id));
    if (w.kind || typeof w.layer !== 'number') return false;
    // Normal-level windows can be documents. Only consider the exact
    // new preview from a completed Live action, then check AX ownership.
    return (
      (w.layer > 0 && !w.title) ||
      (w.layer >= 0 && w.window_id === expected) ||
      (replaced && w.layer === 0 && !w.title && !afterClick.has(positive(w.window_id)))
    );
  });
  if (!floating.length) return;
  const root = rows.find((w) => w.window_id === parent.window);
  if (!root || !visible(root) || root.layer !== 0 || root.kind) throw Error('target_lost');
  const bounds = object(root.bounds);
  const { x: left, y: top, width, height } = bounds;
  if (
    typeof left !== 'number' ||
    typeof top !== 'number' ||
    width !== windowSize.width ||
    height !== windowSize.height
  )
    throw Error('window_not_ready');
  const contained = floating.flatMap((row) => {
    const { x, y, width: w, height: h } = object(row.bounds);
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      typeof w !== 'number' ||
      typeof h !== 'number' ||
      ![x, y, w, h].every(Number.isFinite) ||
      w <= 0 ||
      h <= 0 ||
      x < left ||
      y < top ||
      x + w > left + width ||
      y + h > top + height ||
      (w === width && h === height)
    )
      return [];
    return [{ row, x, y, w, h }];
  });
  if (!contained.length) return;
  if (contained.length !== 1) throw Error('ambiguous_target');
  const { row, x, y, w, h } = contained[0]!;
  const window = positive(row.window_id);
  if (
    window === parent.window ||
    (row.parent_window_id != null && row.parent_window_id !== parent.window)
  )
    throw Error('target_lost');
  const rect = {
    x: (x - left) / width,
    y: (y - top) / height,
    width: w / width,
    height: h / height,
  };
  if (replaced) {
    const last = previous.rect;
    if (
      row.layer !== 0 ||
      row.title ||
      afterClick.has(window) ||
      rect.x >= last.x + last.width ||
      rect.y >= last.y + last.height ||
      rect.x + rect.width <= last.x ||
      rect.y + rect.height <= last.y
    )
      throw Error('target_lost');
  } else if (expected !== undefined && window !== expected) throw Error('target_lost');
  const focused = !!replaced || previous?.focused === true;
  const windows = options.snapshot?.accessibility ?? (await driver.axWindows(pid, bundle));
  const main = windows.find((item) => item.window === parent.window);
  const child = windows.find((item) => item.window === window);
  if (
    main?.standard !== true ||
    (focused
      ? main.main !== true || main.focused || child?.focused !== true
      : main.focused !== true) ||
    main.minimized ||
    main.width !== width ||
    main.height !== height ||
    windows.some((item) => item.focused && item !== (focused ? child : main)) ||
    child?.standard !== false ||
    child.main ||
    (!focused && child.focused) ||
    child.minimized ||
    (child.title || '') !== (row.title || '') ||
    child.width !== w ||
    child.height !== h
  )
    throw Error('target_lost');
  return {
    target: { pid, bundle, name: parent.name, window, windowSize: { width: w, height: h } },
    focused,
    geometry: JSON.stringify([
      focused,
      parent.window,
      window,
      left,
      top,
      width,
      height,
      x,
      y,
      w,
      h,
      row.layer,
      row.title || '',
    ]),
    rect,
  };
}

// A row press on an editable field can merely focus it. For fields that
// advertise a menu, use the exact point in the current lossless view.
export async function menuField(
  driver: Driver,
  parent: Target,
  view: ControlView,
  action: Action,
): Promise<Action | undefined> {
  const size = parent.windowSize,
    frame = view.frame;
  if (action.action !== 'click' || !('row' in action) || !size || !frame || view.protected) return;
  const rows = controlRows(view.controls);
  const root = rows.find((line) => /^\[\d+\] AXWindow\b/.test(line));
  const line = rows.find((line) => line.startsWith('[' + action.row + '] '));
  if (
    !root ||
    !line ||
    !/^\[\d+\] AX(?:TextField|ComboBox)\b/.test(line) ||
    /actions=\[[^\]]*\bpress\b/.test(line)
  )
    return;
  const lookup = await driver.menuElements(parent, view);
  const container = lookup?.(Number(root.slice(1, root.indexOf(']'))));
  const el = lookup?.(action.row);
  if (
    !container ||
    !el ||
    el.enabled !== true ||
    el.hidden ||
    el.subrole === 'AXSearchField' ||
    !Array.isArray(el.actions) ||
    !el.actions.includes('AXShowMenu') ||
    !el.actions.includes('AXConfirm') ||
    el.actions.includes('AXPress')
  )
    return;
  const box = localBounds(parent, container, el);
  if (!box) return;
  const scaleX = frame.width / size.width,
    scaleY = frame.height / size.height;
  const x = Math.floor((box.x + box.w / 2) * scaleX),
    y = Math.floor((box.y + box.h / 2) * scaleY);
  if (
    x < box.x * scaleX ||
    y < box.y * scaleY ||
    x + 1 > (box.x + box.w) * scaleX ||
    y + 1 > (box.y + box.h) * scaleY
  )
    return;
  return { action: 'click', x, y };
}

export async function panelControls(driver: Driver, panel: Panel) {
  const state = await driver.controls(panel.target, undefined, true);
  if (state.protected) throw Error('secure_input');
  if (!state.frame) throw Error('stale_view');
  // Driver.act requires the original single-use snapshot by reference.
  return { snapshot: state, frame: state.frame };
}

// The composite is recognition evidence only. Each window retains a separate
// lossless Live view and no action can use the composite as a driver capture.
export async function overlayPanel(
  driver: Driver,
  local: Peer,
  panel: Panel,
  base: Awaited<ReturnType<Driver['detail']>>,
) {
  const before = await panelControls(driver, panel);
  const shot = await driver.detail(panel.target);
  const after = await panelControls(driver, panel);
  if (
    before.frame.digest !== after.frame.digest ||
    before.snapshot.controls !== after.snapshot.controls ||
    Math.abs(after.frame.width * shot.height - after.frame.height * shot.width) >
      Math.max(shot.width, shot.height)
  )
    throw Error('stale_view');
  const { image } = await local.request('overlay', {
    image: base.image,
    panel: { image: shot.image, ...panel.rect },
  });
  if (
    typeof image !== 'string' ||
    !image.startsWith('data:image/jpeg;base64,') ||
    image.length > 4194304
  )
    throw Error('image');
  return { image, digest: after.frame.digest, controls: after.snapshot.controls };
}

export function panelAction(view: PanelView, frame: Observation['frame'], action: Action) {
  if ('row' in action || action.action === 'drag') throw Error('panel_restricted');
  if (view.focused && action.action === 'key' && action.key === 'escape') return () => action;
  if (!('x' in action)) {
    if (view.focused) throw Error('panel_restricted');
    if (view.panelOnly) return 'refresh';
    return;
  }
  if (!frame) throw Error('stale_view');
  const { x, y, width, height } = view.rect;
  // A low-resolution frame pixel straddling an edge has no unique owner.
  const left = x * frame.width,
    top = y * frame.height;
  const right = (x + width) * frame.width,
    bottom = (y + height) * frame.height;
  if (action.x + 1 <= left || action.y + 1 <= top || action.x >= right || action.y >= bottom) {
    if (view.focused || view.panelOnly) throw Error('panel_restricted');
    return;
  }
  if (
    action.x < left ||
    action.y < top ||
    action.x + 1 > right ||
    action.y + 1 > bottom ||
    (action.action !== 'click' && action.action !== 'scroll')
  )
    throw Error('panel_restricted');
  return (size: { width: number; height: number }): Action => ({
    ...action,
    x: Math.floor(((action.x + 0.5 - left) * size.width) / (right - left)),
    y: Math.floor(((action.y + 0.5 - top) * size.height) / (bottom - top)),
  });
}

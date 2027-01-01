import { localBounds, namedControl } from './ax-targets.js';
import type { ClickRegion } from './vision.js';
import { AXHistory, isCloseButton, listItems, protectedControls, windowControls } from './ax.js';
import { executable } from './device.js';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { cursorMark } from './cursor.js';
import { sendPointer, windowElements } from './pointer.js';
import {
  foregroundLive,
  controlRows,
  registryPointer,
  liveStep,
  type Action,
  type PointerAction,
  type Observation,
} from './actions.js';
import {
  clickReceipt,
  extendedReceipt,
  liveReceipt,
  meta,
  followUp,
  uncertainAXChange,
  type Outcome,
} from './receipts.js';
import { object, positive, stdio, type Peer, type Fields } from './stdio.js';

export const previewUri = 'cua://live/preview';
const capture = { format: 'jpeg', quality: 68, max_width: 384 };
export type Target = {
  pid: number;
  window: number;
  name: string;
  bundle?: string;
  windowSize?: { width: number; height: number };
};
export type Preview = { sequence: number; age: number; image: string };
export type Actor = { view: number; source: string; image: string; play: boolean };
export type ControlView = Observation & { view: number; protected?: boolean };
const actionCapture = { format: 'png', max_width: 384 };
// Private evidence lives only as long as a view. Never serialize it into a
// tool receipt or carry it across driver instances.
const previews = new WeakMap<NonNullable<Observation['frame']>, string>();

// A Stage Manager tile can still be active, on screen and have a valid
// screenshot. Compare to this grant's verified window, including small apps.
function checkWindowSize(target: Target, bounds: unknown) {
  if (!target.windowSize || !bounds) return;
  const { width, height } = object(bounds);
  if (typeof width !== 'number' || typeof height !== 'number') throw Error('protocol');
  if (
    Math.abs(width - target.windowSize.width) > 2 ||
    Math.abs(height - target.windowSize.height) > 2
  )
    throw Error('window_not_ready');
}

// Pin coordinates to the lossless action image. Never send the image or its
// fingerprint to the model. Missing or read-only images disable pixel input.
function frame(content: Fields[]) {
  if (
    content.some(
      (b) => typeof b.text === 'string' && b.text.includes('Coordinate input unavailable.'),
    )
  )
    return;
  const images = content.filter((b) => b.type === 'image');
  const item = images[0];
  if (
    images.length !== 1 ||
    item?.mimeType !== 'image/png' ||
    typeof item.data !== 'string' ||
    !item.data.startsWith('iVBORw0KGgo')
  )
    return;
  const bytes = Buffer.from(item.data, 'base64');
  if (bytes.length < 33 || bytes.toString('ascii', 12, 16) !== 'IHDR') return;
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20);
  if (!width || !height || Math.max(width, height) > actionCapture.max_width) return;
  const result = { width, height, digest: createHash('sha256').update(bytes).digest('hex') };
  previews.set(result, 'data:image/png;base64,' + item.data);
  return result;
}

function image(data: unknown, mime: unknown, limit = 850000) {
  if (
    typeof data !== 'string' ||
    data.length > limit ||
    !(
      (mime === 'image/jpeg' && data.startsWith('/9j/')) ||
      (mime === 'image/png' && data.startsWith('iVBORw0KGgo'))
    ) ||
    !/^[a-zA-Z0-9+/]+=*$/.test(data)
  )
    throw Error('image');
  return 'data:' + mime + ';base64,' + data;
}
function blocks(result: Fields) {
  if (result.isError || !Array.isArray(result.content)) throw Error('refused');
  return result.content.map(object);
}
export function receipt(result: Fields) {
  const state = liveReceipt(result, ['click'], Number(meta(result).window)).status;
  return state === 'executed' || state === 'denied' ? state : 'unknown_outcome';
}

function windowRow(pid: number, window: number, app: string, value: unknown) {
  const clean = (input: string) => input.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ');
  const title = typeof value === 'string' ? clean(value).trim().slice(0, 240) : '';
  return { pid, window, name: (clean(app) + ' — ' + title).slice(0, 145), app, title };
}

export function parseApps(result: Fields): (Target & { app: string; title: string })[] {
  const text = blocks(result).find((item) => item.type === 'text')?.text;
  const prefix = 'Apps with visible windows, frontmost first: ';
  if (typeof text !== 'string' || !text.startsWith(prefix)) throw Error('protocol');
  const rows: unknown = JSON.parse(text.slice(prefix.length, text.lastIndexOf('. Selected: ')));
  if (!Array.isArray(rows)) throw Error('protocol');
  return rows.flatMap((row) => {
    const { pid, app, windows } = object(row);
    if (!Array.isArray(windows) || typeof app !== 'string') throw Error('protocol');
    return windows.map((item) => {
      const { window_id, title } = object(item);
      return windowRow(positive(pid), positive(window_id), app, title);
    });
  });
}

export class Driver {
  private readonly ax = new AXHistory();
  private surfacePeer: Peer | undefined;
  async surface(method: 'display' | 'restore' | 'windows', args: Fields) {
    if (this.reviewedPid !== undefined || this.surfacePeer) throw Error('denied');
    const peer = (this.surfacePeer = stdio(
      executable,
      ['surface'],
      () => {},
      () => {},
    ));
    try {
      return await peer.request(method, args, 15000);
    } finally {
      peer.close();
      this.surfacePeer = undefined;
    }
  }
  async desktopAction(
    step: PointerAction,
    dimensions: { width: number; height: number },
    validate: () => Promise<void>,
  ) {
    if (!('scope' in step) || step.scope !== 'desktop' || this.reviewedPid !== undefined)
      throw Error('denied');
    return sendPointer(
      (name, args) => this.call(name, args),
      undefined,
      { controls: '', desktopFrame: dimensions },
      step,
      async () => undefined,
      validate,
    );
  }
  private input: { target: Target; actor: Actor } | undefined;
  private control: { target: Target; snapshot: ControlView } | undefined;

  constructor(
    private peer: Peer,
    private readonly reviewedPid?: number,
  ) {}
  private call(name: string, args: Fields) {
    return this.peer.request('tools/call', { name, arguments: args }, 30000);
  }
  async initialize() {
    const init = await this.peer.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'hi-skydive', version: '0.1.0' },
    });
    const server = object(init.serverInfo);
    if (server.name !== 'cua-driver' || server.version !== '0.86.0') throw Error('version');
    this.peer.notify('notifications/initialized');
    const { tools } = await this.peer.request('tools/list');
    const { resources } = await this.peer.request('resources/list');
    if (
      !Array.isArray(tools) ||
      !(this.reviewedPid === undefined
        ? ['computer', 'apps'].every((name) => tools.some((t) => object(t).name === name))
        : tools.length === 1 && object(tools[0]).name === 'computer') ||
      !Array.isArray(resources) ||
      !resources.some((r) => object(r).uri === previewUri)
    )
      throw Error('protocol');
  }
  // Keep paths, PIDs and last-used dates local. Search results are hints,
  // never permission to launch or control a process.
  async listApps(query?: string, exactBundle?: string) {
    if (this.reviewedPid !== undefined) throw Error('denied');
    const result = await this.call('list_apps', {});
    if (result.isError) throw Error('refused');
    const { apps } = object(result.structuredContent);
    if (!Array.isArray(apps)) throw Error('protocol');
    const filter = query?.normalize('NFKC').toLowerCase();
    const matches = apps.flatMap((item) => {
      const { name, bundle_id, active, running } = object(item);
      if (typeof name !== 'string' || !name || typeof running !== 'boolean') return [];
      const bundleId = typeof bundle_id === 'string' ? bundle_id : '';
      const match = filter
        ? [name, bundleId].some((value) => value.normalize('NFKC').toLowerCase().includes(filter))
        : running;
      if (exactBundle ? bundleId !== exactBundle : !match) return [];
      return [
        {
          name: name.slice(0, 120),
          ...(bundleId ? { bundleId: bundleId.slice(0, 120) } : {}),
          running,
          active: active === true,
        },
      ];
    });
    return {
      status: 'listed',
      untrusted: true,
      apps: matches.slice(0, 48),
      truncated: matches.length > 48,
    };
  }
  async windows() {
    return parseApps(await this.call('apps', {}));
  }
  async registryWindows(pid: number) {
    if (this.reviewedPid !== undefined) throw Error('denied');
    const result = await this.call('list_windows', { pid, on_screen_only: false });
    if (result.isError) throw Error('window_not_ready');
    const { windows } = object(result.structuredContent);
    if (!Array.isArray(windows)) throw Error('protocol');
    return windows.map(object).filter((row) => row.pid === pid);
  }
  // AX supplies the application's own window order and real size. The Live
  // registry supplies composited geometry, including windows on other Spaces.
  async applicationWindows(pid: number, bundle: string, app: string) {
    return (await this.applicationInventory(pid, bundle, app)).candidates;
  }
  async axWindows(pid: number, bundle: string) {
    const ax = await this.surface('windows', { pid, bundle });
    if (typeof ax.error === 'string') throw Error(ax.error);
    if (ax.pid !== pid || ax.bundle !== bundle) throw Error('target_lost');
    if (!Array.isArray(ax.windows)) throw Error('protocol');
    return ax.windows.map(object);
  }
  async applicationInventory(pid: number, bundle: string, app: string) {
    const accessibility = await this.axWindows(pid, bundle);
    const windows = await this.registryWindows(pid);
    const cg = new Map<number, Fields>();
    const excluded = new Set<number>();
    for (const row of windows) {
      const id = positive(row.window_id);
      if (row.kind || (row.layer != null && row.layer !== 0)) excluded.add(id);
      else cg.set(id, row);
    }
    // AX may contain minimized windows missing entirely from CG. When AX
    // exposes no windows, keep CG candidates but never infer focus from z-order.
    const rows = accessibility.length
      ? accessibility.filter((w) => w.standard === true)
      : Array.from(cg.keys(), (window): Fields => ({ window }));
    const candidates = rows.flatMap((axWindow) => {
      const id = positive(axWindow.window);
      if (excluded.has(id)) return [];
      const row = cg.get(id);
      const bounds = row && object(row.bounds);
      const { width, height, x, y } = bounds ?? {};
      const knownSize = typeof axWindow.width === 'number' && typeof axWindow.height === 'number';
      const minimized = axWindow.minimized === true || row?.minimized === true;
      const ready =
        row?.is_on_screen === true &&
        row.on_current_space !== false &&
        !minimized &&
        typeof width === 'number' &&
        width > 0 &&
        typeof height === 'number' &&
        height > 0 &&
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        (knownSize
          ? Math.abs(width - Number(axWindow.width)) <= 2 &&
            Math.abs(height - Number(axWindow.height)) <= 2
          : width > 320 || height > 320);
      return [
        {
          ...windowRow(
            pid,
            id,
            typeof row?.app_name === 'string' ? row.app_name : app,
            axWindow.title || row?.title,
          ),
          focused: axWindow.focused === true,
          main: axWindow.main === true,
          ax: axWindow.standard === true,
          minimized,
          bundle,
          ...(ready && { windowSize: { width, height } }),
          geometry: ready ? JSON.stringify([x, y, width, height]) : '',
        },
      ];
    });
    return { candidates, accessibility, registry: windows };
  }
  closeRow(target: Target, controls: string) {
    return this.ax.closeRow(target, controls);
  }
  resetAX() {
    this.ax.clear();
  }
  async getAXState(target: Target, reset = false, checkFocus = false) {
    if (this.reviewedPid !== undefined) throw Error('denied');
    this.discardView();
    return this.ax.read(
      target,
      async (since) => {
        const reply = await this.call('get_window_state', {
          pid: target.pid,
          window_id: target.window,
          tree_format: 'both',
          include_accessibility_tree: true,
          include_screenshot: false,
          ...(since && { since }),
        });
        if (reply.isError) throw Error('refused');
        const data = object(reply.structuredContent);
        checkWindowSize(target, data.window_bounds);
        return data;
      },
      reset,
      checkFocus,
    );
  }
  async select(pid: number) {
    this.resetAX();
    this.discardView();
    if (this.reviewedPid !== undefined) {
      if (pid !== this.reviewedPid) throw Error('target_lost');
      return;
    }
    const selection = await this.call('apps', { select: pid });
    if (
      selection.isError === true &&
      Array.isArray(selection.content) &&
      selection.content[0]?.text === 'no visible window for that process. Call apps to list apps'
    )
      throw Error('window_not_ready');
    blocks(selection);
  }
  async subscribe() {
    await this.peer.request('resources/subscribe', { uri: previewUri });
  }
  async preview(target: Target): Promise<Preview> {
    const { contents } = await this.peer.request('resources/read', { uri: previewUri });
    if (!Array.isArray(contents) || contents.length !== 1) throw Error('protocol');
    const item = object(contents[0]),
      m = object(item._meta);
    if (item.uri !== previewUri || m.window !== target.window || m.display_only !== true)
      throw Error('target');
    if (typeof m.age_ms !== 'number' || !Number.isSafeInteger(m.age_ms) || m.age_ms < 0)
      throw Error('protocol');
    return {
      sequence: positive(m.sequence),
      age: m.age_ms,
      image: image(item.blob, item.mimeType),
    };
  }
  async observe(target: Target, controls = false): Promise<Actor> {
    this.discardView();
    const result = await this.call('computer', {
      window: target.window,
      ...capture,
      image_only: !controls,
    });
    const content = blocks(result),
      m = meta(result);
    if (m.window !== target.window || typeof m.source !== 'string' || m.requested !== 0)
      throw Error('target');
    const screenshot = content.filter((item) => item.type === 'image').at(-1);
    const text = content
      .filter((item) => item.type === 'text')
      .map((item) => item.text)
      .join('\n');
    // Only the private test player is eligible. The driver resolves the exact name again.
    const play =
      controls &&
      text.match(/\bPlay\b/g)?.length === 1 &&
      !/(?:dialog|sheet|truncated|partial accessibility|partial tree)/i.test(text);
    const actor = Object.freeze({
      view: positive(m.view),
      source: m.source,
      image: image(screenshot?.data, screenshot?.mimeType),
      play,
    });
    if (play) this.input = { target: { ...target }, actor };
    return actor;
  }
  async controls(
    target: Target,
    desktopFrame?: Observation['desktopFrame'],
    visual = false,
  ): Promise<ControlView> {
    if (this.reviewedPid !== undefined && this.reviewedPid !== target.pid)
      throw Error('target_lost');
    this.discardView();
    // Live stops its selection if discovery sees no windows during a Space
    // transition. Rebind only this process, then ask for the same window ID.
    const read = () => this.call('computer', { window: target.window, ...actionCapture });
    let result = await read();
    let m = meta(result);
    let retries = visual ? 2 : 1;
    while (
      result.isError === true &&
      m.window === null &&
      m.view === null &&
      m.requested === 0 &&
      m.attempted === 0 &&
      m.completed === 0 &&
      m.missing_receipt === false &&
      Array.isArray(result.content)
    ) {
      // A window inventory can precede the error in the journal.
      const message = result.content.filter((part) => part?.type === 'text').at(-1)?.text;
      const rebind =
        message === 'authorized app has no visible windows. Use apps to select an app.';
      const preview =
        message === 'preview unavailable. Observe again before deciding whether to retry.';
      const transition =
        visual &&
        (rebind ||
          message ===
            'authorized app has no visible windows. Observe again before deciding whether to retry.');
      if (!preview && !transition) break;
      if (retries-- <= 0 || (rebind && this.reviewedPid !== undefined))
        throw Error(visual ? 'window_not_ready' : 'no_preview');
      await delay(550);
      if (rebind) await this.select(target.pid);
      result = await read();
      m = meta(result);
    }
    if (m.window !== target.window || m.requested !== 0) throw Error('target_lost');
    const view = positive(m.view);
    const prefix = 'Current view ' + view + ' · window ' + target.window + '\n';
    const content = blocks(result);
    // Live emits the window inventory on initial observation and whenever
    // bounds change. A grant must never follow the same ID into a thumbnail.
    if (target.windowSize) {
      const inventory = content.find(
        (b) => typeof b.text === 'string' && b.text.startsWith('Windows: '),
      )?.text;
      if (typeof inventory === 'string') {
        const rows = object(JSON.parse(inventory.slice('Windows: '.length)));
        checkWindowSize(target, object(rows[target.window]).bounds);
      }
    }
    const text = content.find((b) => typeof b.text === 'string' && b.text.startsWith(prefix))?.text;
    if (typeof text !== 'string') throw Error('protocol');
    // The driver can append the app-wide menu bar to a window's AX tree.
    // Exclude it and never offer a partially displayed row for approval.
    const tree = text.slice(prefix.length);
    const controls = windowControls(tree);
    const pixels = frame(content);
    const snapshot = Object.freeze({
      view,
      controls,
      ...(protectedControls(tree) && { protected: true }),
      ...(desktopFrame ? { desktopFrame } : {}),
      ...(pixels ? { frame: pixels } : {}),
    });
    this.control = { target: { ...target }, snapshot };
    return snapshot;
  }
  menuElements(target: Target, view: ControlView) {
    return windowElements(
      (name, args) => this.call(name, { ...args, include_accessibility_tree: true }),
      target,
      view,
    );
  }
  // Only a single verified control or a unique OCR label can survive an
  // unrelated redraw. Keyboard, arbitrary points and gestures stay strict.
  async sameTarget(
    local: Peer,
    target: Target,
    before: Observation & { closeRow?: number; captureStart?: Observation['frame'] },
    after: ControlView,
    action: Action,
    regions: ClickRegion[] | undefined,
  ) {
    const { captureStart } = before;
    const a = before.frame,
      b = after.frame,
      size = target.windowSize;
    if (
      !size ||
      !a ||
      !b ||
      a.width !== b.width ||
      a.height !== b.height ||
      before.controls !== after.controls ||
      !previews.has(a) ||
      !previews.has(b)
    )
      return false;
    let x: number, y: number, w: number, h: number;
    let list = false;
    let neighbor: ClickRegion['neighbor'];
    if ('row' in action) {
      const row = action.row;
      const root = controlRows(after.controls).find((line) => /^\[\d+\] AXWindow\b/.test(line));
      if (!root) return false;
      const label = listItems(after.controls).find((item) => item.row === row)?.label;
      const lookup = await windowElements(
        (name, args) => this.call(name, args),
        target,
        after,
        label ? { row, label } : undefined,
      );
      const container = lookup?.(Number(root.slice(1, root.indexOf(']')))),
        item = lookup?.(row);
      if (!container || !item || item.enabled === false || item.hidden === true) return false;
      list = !!label;
      const close = before.closeRow === row && isCloseButton(item);
      if (!list && !namedControl(item) && !close) return false;
      const rect = localBounds(target, container, item);
      if (!rect) return false;
      x = (rect.x * b.width) / size.width;
      y = (rect.y * b.height) / size.height;
      w = (rect.w * b.width) / size.width;
      h = (rect.h * b.height) / size.height;
    } else if ('x' in action && regions) {
      // Tiny labels can be only a few pixels tall after downscaling. Include
      // rounding error in the centre test, but never accept an outside point.
      const hits = regions.filter(
        (r) =>
          action.x + 0.5 >= r.x * b.width &&
          action.x + 0.5 < (r.x + r.width) * b.width &&
          action.y + 0.5 >= r.y * b.height &&
          action.y + 0.5 < (r.y + r.height) * b.height,
      );
      if (hits.length !== 1) return false;
      const box = hits[0]!;
      neighbor = box.neighbor;
      x = box.x * b.width;
      y = box.y * b.height;
      w = box.width * b.width;
      h = box.height * b.height;
      if (
        w < 2 ||
        h < 2 ||
        Math.abs(action.x + 0.5 - (x + w / 2)) > w / 4 + 1 ||
        Math.abs(action.y + 0.5 - (y + h / 2)) > h / 4 + 1
      )
        return false;
    } else return false;
    const pad = Math.max(12, h);
    // Expand only the region compared across captures, never the hit area.
    if (neighbor) {
      const left = Math.min(x, neighbor.x * b.width);
      const top = Math.min(y, neighbor.y * b.height);
      w = Math.max(x + w, (neighbor.x + neighbor.width) * b.width) - left;
      h = Math.max(y + h, (neighbor.y + neighbor.height) * b.height) - top;
      x = left;
      y = top;
    }
    const area = {
      after: previews.get(b),
      left: Math.max(0, Math.floor(x - pad)),
      right: Math.min(b.width, Math.ceil(x + w + pad)),
      top: list ? 0 : Math.max(0, Math.floor(y - pad)),
      bottom: list ? b.height : Math.min(b.height, Math.ceil(y + h + pad)),
    };
    for (const frame of captureStart ? [a, captureStart] : [a]) {
      if (!previews.has(frame) || frame.width !== b.width || frame.height !== b.height)
        return false;
      const check = await local.request('sameRegion', { ...area, before: previews.get(frame) });
      if (check.same !== true) return false;
    }
    return true;
  }
  // A separate read-only registry capture preserves the Live camera settings,
  // sequence and action anchors. Never pass a capture ID to the OCR path.
  async detail(target: Target) {
    const result = await this.call('get_window_state', {
      pid: target.pid,
      window_id: target.window,
      display_only: true,
      include_screenshot: true,
      include_accessibility_tree: false,
      max_image_dimension: 2048,
      screenshot_format: 'jpeg',
    });
    const images = blocks(result).filter((b) => b.type === 'image');
    const data = object(result.structuredContent);
    if (data.pid !== target.pid || data.window_id !== target.window) throw Error('target_lost');
    checkWindowSize(target, data.window_bounds);
    if (
      data.display_only !== true ||
      data.screenshot_frame_valid !== true ||
      data.screenshot_composited === true ||
      data.status === 'refused' ||
      images.length !== 1 ||
      images[0]?.mimeType !== data.screenshot_mime_type
    )
      throw Error('image');
    const width = positive(data.screenshot_width),
      height = positive(data.screenshot_height);
    if (width > 2048 || height > 2048) throw Error('image');
    return {
      width,
      height,
      image: image(images[0]?.data, data.screenshot_mime_type, 4 * 1024 * 1024 - 32),
    };
  }

  private async windowCapture(target: Target, snapshot: ControlView) {
    const shot = await this.call('get_window_state', {
      pid: target.pid,
      window_id: target.window,
      include_screenshot: true,
      include_accessibility_tree: false,
      max_image_dimension: actionCapture.max_width,
      screenshot_format: 'png',
    });
    if (shot.isError || !shot.structuredContent) return;
    const data = object(shot.structuredContent);
    const pixels = frame(blocks(shot));
    if (
      !pixels ||
      pixels.digest !== snapshot.frame?.digest ||
      data.pid !== target.pid ||
      data.window_id !== target.window ||
      data.screenshot_frame_valid !== true ||
      data.screenshot_composited === true ||
      data.display_only === true ||
      data.screenshot_width !== pixels.width ||
      data.screenshot_height !== pixels.height ||
      typeof data.capture_id !== 'string' ||
      !data.capture_id
    )
      return;
    return data.capture_id;
  }
  async act(
    target: Target,
    snapshot: ControlView,
    actions: Action[],
    validate: () => Promise<void>,
    display?: (mark: Fields) => void,
    parent?: Target,
  ): Promise<Outcome> {
    const pending = this.control;
    this.discardView();
    if (
      !pending ||
      pending.snapshot !== snapshot ||
      pending.target.window !== target.window ||
      pending.target.pid !== target.pid ||
      !actions.length ||
      actions.length > 12
    )
      return { status: 'denied' };
    if (actions.some(foregroundLive) !== (this.reviewedPid === target.pid))
      return { status: 'denied' };
    const show = (action: Action, element?: Fields) => {
      if (!display) return;
      const mark = cursorMark(action, snapshot.frame, element);
      if (mark) display(mark);
    };
    const single = actions.length === 1 ? actions[0] : undefined;
    // The pinned packed transport forwards these specific registry tools.
    // Derive names, targets and delivery only from the validated plan and grant.
    if (single) {
      const pointer = registryPointer(single);
      if (pointer)
        return sendPointer(
          (name, args) => this.call(name, args),
          target,
          snapshot,
          pointer,
          () => this.windowCapture(target, snapshot),
          validate,
          (el) => show(pointer, el),
        );
      const address = {
        target: { kind: 'window', pid: target.pid, window_id: target.window },
        delivery_mode: 'background',
      };
      switch (single.action) {
        case 'clipboard_read':
          return extendedReceipt(
            await this.call('clipboard_read', { include_text: true }),
            single.action,
          );
        case 'clipboard_write':
          return extendedReceipt(
            await this.call('clipboard_write', { text: single.text }),
            single.action,
          );
        case 'press_key':
        case 'copy':
        case 'cut':
        case 'paste':
        case 'redo': {
          const key =
            single.action === 'press_key'
              ? single.key
              : { copy: 'c', cut: 'x', paste: 'v', redo: 'z' }[single.action];
          const modifiers =
            single.action === 'press_key'
              ? single.modifiers
              : single.action === 'redo'
                ? ['cmd', 'shift']
                : ['cmd'];
          const receipt = extendedReceipt(
            await this.call('press_key', { ...address, key, modifiers }),
            single.action,
          );
          if (receipt.status === 'sent' || receipt.status === 'executed') show(single);
          return receipt;
        }
      }
    }
    // Live omits AX geometry. Resolve at most one private tree for this
    // whole turn. This lookup never supplies a target to the input path.
    let elements: ((row: number) => Fields | undefined) | undefined;
    if (display && actions.some((a) => 'row' in a)) {
      elements = await windowElements((name, args) => this.call(name, args), target, snapshot);
      // The lease can expire during a tree read, even a refused one.
      await validate();
    }
    let shown = 0;
    const step = (n: number) => {
      if (n !== shown + 1) return;
      const action = actions[n - 1];
      if (!action) return;
      shown = n;
      show(action, 'row' in action ? elements?.(action.row) : undefined);
    };
    if (single?.action === 'drag') step(1);
    const args = { view: snapshot.view, actions: actions.map(liveStep), ...actionCapture };
    const result = display
      ? await this.peer.request('tools/call', { name: 'computer', arguments: args }, 30000, (p) => {
          if (
            p.total === actions.length &&
            p.message === 'Step returned OK' &&
            typeof p.progress === 'number'
          )
            step(p.progress);
        })
      : await this.call('computer', args);
    let receipt = liveReceipt(
      result,
      actions.map((s) => s.action),
      target.window,
    );
    const follow =
      receipt.status === 'unknown_outcome' && single && target.bundle && target.windowSize
        ? followUp(result, single, target.window, snapshot.view, parent?.window)
        : undefined;
    if (follow?.change) receipt.windowChange = follow.change;
    if (follow?.reobserve && single && target.bundle && target.windowSize) {
      // Discard the follow-up view. The caller must read the original window
      // again. Never inherit another document's focus or authorize a modal.
      const windows = await this.applicationWindows(target.pid, target.bundle, target.name);
      const original = windows.find((w) => w.window === (parent ?? target).window);
      const popup = meta(result).window;
      const size = parent ? parent.windowSize : target.windowSize;
      if (
        size &&
        original?.focused &&
        original.windowSize?.width === size.width &&
        original.windowSize.height === size.height &&
        !windows.some((w) => w !== original && (w.window === popup || w.focused))
      ) {
        await validate();
        receipt = {
          status: 'sent',
          reobserve: true,
          ...(!parent && typeof popup === 'number' && { previewWindow: popup }),
          steps: [{ action: single.action, status: 'sent' }],
        };
      }
    }
    const click = single && clickReceipt(result, single, receipt);
    if (click?.dispatch === 'unknown') {
      const change =
        click.axOutcomeUnknown && single?.action === 'click' && !parent
          ? uncertainAXChange(result, target.window, snapshot.view)
          : undefined;
      return { status: 'unknown_outcome', click, ...(change && { windowChange: change }) };
    }
    if (click) {
      receipt.click = click;
      if (
        receipt.status === 'executed' &&
        click.requiresVerification &&
        click.delivery !== 'unknown'
      ) {
        receipt.status = 'sent';
        receipt.steps = [{ action: single!.action, status: 'sent' }];
      }
    }
    // The last progress event can arrive with the final receipt.
    if (display && (receipt.status === 'executed' || receipt.status === 'sent')) {
      for (let i = shown; i < actions.length; i++) step(i + 1);
    }
    return receipt;
  }
  async play(target: Target, actor: Actor) {
    const pending = this.input;
    this.input = undefined;
    if (
      !pending ||
      pending.actor !== actor ||
      pending.target.pid !== target.pid ||
      pending.target.window !== target.window
    )
      return 'denied';
    const res = await this.call('computer', {
      view: actor.view,
      actions: [{ click: 'Play' }],
      ...capture,
    });
    const status = receipt(res);
    if (status === 'executed' && meta(res).window !== target.window) return 'unknown_outcome';
    return status;
  }
  discardView() {
    this.input = undefined;
    this.control = undefined;
  }
  stop() {
    this.resetAX();
    this.surfacePeer?.close();
    this.discardView();
    const timeout = setTimeout(() => this.peer.close(), 450);
    void this.call('computer', { stop: true })
      // Stop is final. Disconnect also revokes the session if the driver cannot acknowledge.
      .catch(() => this.peer.close())
      .finally(() => {
        clearTimeout(timeout);
        this.peer.close();
      });
  }
}

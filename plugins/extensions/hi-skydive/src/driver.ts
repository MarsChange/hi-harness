import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { cursorMark } from './cursor.js';
import { sendPointer, windowElements } from './pointer.js';
import {
  foregroundLive,
  registryPointer,
  liveStep,
  type Action,
  type Observation,
} from './actions.js';
import { extendedReceipt, liveReceipt, meta, type Outcome } from './receipts.js';
import { object, positive, type Peer, type Fields } from './stdio.js';

export const previewUri = 'cua://live/preview';
const capture = { format: 'jpeg', quality: 68, max_width: 384 };
export type Target = { pid: number; window: number; name: string };
export type Preview = { sequence: number; age: number; image: string };
export type Actor = { view: number; source: string; image: string; play: boolean };
export type ControlView = Observation & { view: number };
const actionCapture = { format: 'png', max_width: 384 };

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
  return { width, height, digest: createHash('sha256').update(bytes).digest('hex') };
}

function image(data: unknown, mime: unknown) {
  if (
    typeof data !== 'string' ||
    data.length > 850000 ||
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
      const name = (app + ' — ' + (typeof title === 'string' ? title : ''))
        .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ')
        .slice(0, 145);
      return {
        pid: positive(pid),
        window: positive(window_id),
        name,
        app,
        title:
          typeof title === 'string'
            ? title
                .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ')
                .trim()
                .slice(0, 240)
            : '',
      };
    });
  });
}

export class Driver {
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
  async windows() {
    return parseApps(await this.call('apps', {}));
  }
  async select(pid: number) {
    this.discardView();
    if (this.reviewedPid !== undefined) {
      if (pid !== this.reviewedPid) throw Error('target_lost');
      return;
    }
    blocks(await this.call('apps', { select: pid }));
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
  async controls(target: Target, desktopFrame?: Observation['desktopFrame']): Promise<ControlView> {
    if (this.reviewedPid !== undefined && this.reviewedPid !== target.pid)
      throw Error('target_lost');
    this.discardView();
    // ScreenCaptureKit can miss the first preview while the window redraws.
    // Refresh that observation once, never resubmit an action or switch windows.
    const read = () => this.call('computer', { window: target.window, ...actionCapture });
    let result = await read();
    let m = meta(result);
    if (
      m.window === null &&
      m.view === null &&
      m.requested === 0 &&
      m.attempted === 0 &&
      Array.isArray(result.content) &&
      result.content[0]?.text ===
        'preview unavailable. Observe again before deciding whether to retry.'
    ) {
      await delay(150);
      result = await read();
      m = meta(result);
    }
    if (m.window !== target.window || m.requested !== 0) throw Error('target');
    const view = positive(m.view);
    const prefix = 'Current view ' + view + ' · window ' + target.window + '\n';
    const content = blocks(result);
    const text = content.find((b) => typeof b.text === 'string' && b.text.startsWith(prefix))?.text;
    if (typeof text !== 'string') throw Error('protocol');
    // The driver can append the app-wide menu bar to a window's AX tree.
    // Exclude it and never offer a partially displayed row for approval.
    const tree = text
      .slice(prefix.length)
      .split(/^- \[\d+\] AXMenuBar\b/m, 1)[0]!
      .trimEnd();
    const controls =
      tree.length <= 8000 ? tree : tree.slice(0, Math.max(0, tree.lastIndexOf('\n', 8000)));
    const pixels = frame(content);
    const snapshot = Object.freeze({
      view,
      controls,
      ...(desktopFrame ? { desktopFrame } : {}),
      ...(pixels ? { frame: pixels } : {}),
    });
    this.control = { target: { ...target }, snapshot };
    return snapshot;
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
    const receipt = liveReceipt(
      result,
      actions.map((s) => s.action),
      target.window,
    );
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

import { compactRow, listItems, windowTree } from './ax.js';
import { controlRows, isDesktop, type Dimensions, type PointerAction } from './actions.js';
import type { ControlView, Target } from './driver.js';
import { extendedReceipt, type Outcome } from './receipts.js';
import { object, type Fields } from './stdio.js';

type Call = (name: string, args: Fields) => Promise<Fields>;
const stale: Outcome = { status: 'stale_view' };

// A Live row number isn't an element token. Resolve it in a new, private
// snapshot and compare the displayed row before using that snapshot's token.
export async function windowElements(
  call: Call,
  target: Target,
  view: Pick<ControlView, 'controls'>,
  expectedListItem?: { row: number; label: string },
) {
  const reply = await call('get_window_state', {
    pid: target.pid,
    window_id: target.window,
    include_screenshot: false,
    tree_format: 'both',
  });
  if (reply.isError || !reply.structuredContent) return;
  const data = object(reply.structuredContent);
  if (
    data.pid !== target.pid ||
    data.window_id !== target.window ||
    data.degraded === true ||
    typeof data.snapshot_id !== 'string' ||
    !/^s[0-9a-f]{8}$/.test(data.snapshot_id) ||
    typeof data.tree_markdown !== 'string' ||
    !Array.isArray(data.elements)
  )
    return;
  const elements = data.elements.map(object);
  const tree = windowTree(data.tree_markdown);
  if (
    expectedListItem &&
    listItems(tree).find((item) => item.row === expectedListItem.row)?.label !==
      expectedListItem.label
  )
    return;
  const visible = controlRows(view.controls);
  const refreshed = controlRows(tree);
  const snapshot = data.snapshot_id;
  return (row: number) => {
    const rows = elements.filter((e) => e.element_index === row);
    const el = rows[0];
    if (
      rows.length !== 1 ||
      !el ||
      el.is_password === true ||
      el.element_token !== snapshot + ':' + row
    )
      return;
    const prefix = '[' + row + '] ';
    const observed = visible.filter((l) => l.startsWith(prefix));
    const fresh = refreshed.filter((l) => l.startsWith(prefix));
    if (observed.length !== 1 || fresh.length !== 1 || !observed[0]?.startsWith(prefix + el.role))
      return;
    const compact = compactRow(fresh[0]!);
    if (observed[0] !== compact) return;
    return el;
  };
}

// Primary display coordinates are in macOS points. The driver consumes pixels
// of its own most recent desktop capture, even for drag and wheel events.
async function desktop(call: Call, dimensions: Dimensions) {
  const result = await call('get_desktop_state', { max_image_dimension: 1366 });
  if (result.isError || !result.structuredContent) return;
  const data = object(result.structuredContent);
  const { screenshot_width: w, screenshot_height: h } = data;
  if (
    data.display !== 'primary' ||
    data.display_only === true ||
    data.screen_width !== dimensions.width ||
    data.screen_height !== dimensions.height ||
    typeof w !== 'number' ||
    typeof h !== 'number' ||
    !Number.isSafeInteger(w) ||
    !Number.isSafeInteger(h) ||
    w < 1 ||
    h < 1 ||
    Math.max(w, h) > 1366 ||
    typeof data.capture_id !== 'string' ||
    !data.capture_id
  )
    return;
  return { capture: data.capture_id, scaleX: w / dimensions.width, scaleY: h / dimensions.height };
}

export async function sendPointer(
  call: Call,
  target: Target | undefined,
  view: Omit<ControlView, 'view'>,
  step: PointerAction,
  windowCapture: () => Promise<string | undefined>,
  validate: () => Promise<void>,
  display?: (element?: Fields) => void,
): Promise<Outcome> {
  const global = isDesktop(step);
  if (!global && !target) return stale;
  const address = global
    ? { kind: 'desktop', display_id: 'primary' }
    : { kind: 'window', pid: target!.pid, window_id: target!.window };
  const foreground = global || step.delivery === 'foreground';
  const tool = step.action === 'scroll' || step.action === 'drag' ? step.action : 'click';
  let element: Fields | undefined;
  const prepare = async (front: boolean): Promise<Fields | undefined> => {
    const args: Fields = { target: address, delivery_mode: front ? 'foreground' : 'background' };
    if ('modifiers' in step) args.modifier = step.modifiers;
    if ('row' in step) {
      if (!target) return;
      element = (await windowElements(call, target, view))?.(step.row);
      if (!element) return;
      args.element_token = element.element_token;
    }
    if ('x' in step) {
      let sx = 1,
        sy = 1,
        capture: string;
      if (global) {
        const frame = view.desktopFrame && (await desktop(call, view.desktopFrame));
        if (!frame) return;
        sx = frame.scaleX;
        sy = frame.scaleY;
        capture = frame.capture;
      } else {
        const id = await windowCapture();
        if (!id) return;
        capture = id;
      }
      if (step.action === 'drag') {
        Object.assign(args, {
          from_x: step.x * sx,
          from_y: step.y * sy,
          to_x: step.toX * sx,
          to_y: step.toY * sy,
        });
        if (step.durationMs !== undefined) args.duration_ms = step.durationMs;
        if (step.steps !== undefined) args.steps = step.steps;
        if (step.button) args.button = step.button;
      } else {
        args.x = step.x * sx;
        args.y = step.y * sy;
        if (tool === 'click' && step.action !== 'hover') args.capture_id = capture;
      }
    }
    switch (step.action) {
      case 'drag':
        break;
      case 'scroll':
        args.by = step.by ?? 'line';
        args.direction = step.direction;
        args.amount = step.amount;
        break;
      case 'hover':
        args.button = 'none';
        break;
      case 'middle_click':
        args.button = 'middle';
        break;
      case 'right_click':
        args.button = 'right';
        break;
      case 'triple_click':
        args.count = 3;
        break;
      case 'double_click':
        args.count = 2;
        break;
    }
    return args;
  };
  const args = await prepare(foreground);
  if (!args) return stale;
  await validate();
  if (step.action === 'drag') display?.();
  const result = await call(tool, args);
  if (
    step.action === 'scroll' &&
    step.delivery === 'fallback' &&
    result.isError === true &&
    result.structuredContent
  ) {
    const data = object(result.structuredContent);
    // Only an explicit no-input refusal can be retried. Refresh the target
    // and re-check the local writer after the first attempt.
    if (
      data.effect === 'refused' &&
      data.code === 'background_unavailable' &&
      data.escalation &&
      object(data.escalation).recommended === 'foreground'
    ) {
      const next = await prepare(true);
      if (!next) return stale;
      await validate();
      return extendedReceipt(await call(tool, next), step.action);
    }
  }
  const receipt = extendedReceipt(result, step.action);
  if (step.action !== 'drag' && (receipt.status === 'sent' || receipt.status === 'executed'))
    display?.(element);
  return receipt;
}

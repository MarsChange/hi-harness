import type { JsonValue } from '@hi-harness/plugin-sdk';
import type { CuaFrameSource } from './frames.js';
import { LiveFailure } from './types.js';
import { object } from '../stdio.js';
import type { LiveExecutor, LiveActionResult, LiveCommand, LiveFrame } from './types.js';

function mapCommand(
  { verb, args }: LiveCommand,
  seen: ReturnType<CuaFrameSource['consume']>,
): JsonValue {
  const { frame, view, scaleX, scaleY } = seen;
  const point = (x: unknown, y: unknown) => {
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      x < 0 ||
      x >= frame.width ||
      y < 0 ||
      y >= frame.height
    )
      throw new LiveFailure('invalid_point');
    return { x: Math.floor(x * scaleX), y: Math.floor(y * scaleY) };
  };
  // The ordinary Computer parser and preflight run again after translation.
  switch (verb) {
    case 'click':
    case 'double_click':
    case 'right_click':
      return { action: verb, view, ...point(args.x, args.y) };
    case 'drag': {
      const to = point(args.toX, args.toY);
      return { action: 'drag', view, ...point(args.x, args.y), toX: to.x, toY: to.y };
    }
    case 'scroll': {
      const dx = Number(args.dx),
        dy = Number(args.dy);
      if (Boolean(dx) === Boolean(dy)) throw new LiveFailure('invalid_scroll');
      return {
        action: 'scroll',
        view,
        ...point(args.x, args.y),
        amount: Math.abs(dx || dy),
        direction: dx ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up',
      };
    }
    case 'click_row':
      return { action: 'click', view, row: args.row! };
    case 'press':
      return { action: 'key', view, key: args.key! };
    case 'type':
      return args.row !== undefined
        ? { action: 'type', view, row: args.row, value: args.text! }
        : { action: 'insert', view, text: args.text! };
    case 'hotkey':
      if (args.key === 'cmd+f' || args.key === 'cmd+a')
        return { action: args.key === 'cmd+f' ? 'find' : 'select_all', view };
  }
  throw new LiveFailure('unsupported_action');
}

export class CuaExecutor implements LiveExecutor {
  #active = false;
  constructor(private readonly frames: CuaFrameSource) {}
  beginTask() {
    if (this.#active) throw new LiveFailure('busy');
    this.#active = true;
  }
  async releaseAll() {
    // CUA releases each gesture atomically. No held-key verbs are exposed.
    this.frames.close();
  }
  async endTask() {
    this.#active = false;
  }
  async execute(
    command: LiveCommand,
    frame: LiveFrame | undefined,
    signal: AbortSignal,
  ): Promise<LiveActionResult> {
    signal.throwIfAborted();
    if (!this.#active || command.kind !== 'gui') throw new LiveFailure('invalid_command');
    const startedAt = Date.now();
    const seen = this.frames.consume(frame);
    if (seen.frame.readOnly)
      return {
        command,
        startedAt,
        finishedAt: Date.now(),
        ok: false,
        dispatch: 'unattempted',
        error: 'stale_context',
      };
    const input = mapCommand(command, seen);
    const result = await this.frames.read(input);
    const base = { command, startedAt, finishedAt: Date.now() };
    const status = result.status;
    if (status === 'stale_view')
      return { ...base, ok: false, dispatch: 'unattempted', error: 'stale_context' };
    if (status !== 'sent' && status !== 'executed')
      return {
        ...base,
        ok: false,
        dispatch: status === 'unknown_outcome' ? 'unknown' : 'unattempted',
        error: String(status),
      };
    const settled = this.frames.latest();
    const { x, y } = result.panelPoint ? object(result.panelPoint) : {};
    return {
      ...base,
      ok: true,
      dispatch: status,
      ...(typeof x === 'number' &&
        typeof y === 'number' &&
        x >= 0 &&
        x < 1 &&
        y >= 0 &&
        y < 1 && { panelPoint: { x, y } }),
      ...(settled && { settledFrameSeq: settled.companionSeq }),
    };
  }
}

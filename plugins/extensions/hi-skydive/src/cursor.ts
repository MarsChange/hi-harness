import type { Action, Frame } from './actions.js';
import type { Fields } from './stdio.js';

// Only geometry and a fixed glyph reach the cursor. Never forward control
// labels, keyboard data, clipboard contents or private driver tokens.
export function cursorMark(action: Action, frame?: Frame, element?: Fields): Fields | undefined {
  if (
    action.action === 'expect' ||
    action.action === 'clipboard_read' ||
    action.action === 'clipboard_write'
  )
    return;
  const kind =
    action.action === 'scroll' || action.action === 'drag'
      ? action.action
      : action.action.endsWith('click')
        ? 'click'
        : 'typing';
  const mark: Fields = { kind };
  if (action.action === 'scroll') mark.direction = action.direction;
  if ('x' in action && frame) {
    mark.u = action.x / frame.width;
    mark.v = action.y / frame.height;
    if (action.action === 'drag') {
      mark.toU = action.toX / frame.width;
      mark.toV = action.toY / frame.height;
      mark.durationMs = action.durationMs ?? 500;
    }
  } else if (element?.frame && typeof element.frame === 'object') {
    const { x, y, w, h } = element.frame as Fields;
    if (
      typeof x === 'number' &&
      typeof y === 'number' &&
      typeof w === 'number' &&
      typeof h === 'number' &&
      w > 0 &&
      h > 0 &&
      [x, y, w, h].every(Number.isFinite)
    ) {
      mark.screenX = x + w / 2;
      mark.screenY = y + h / 2;
    }
  }
  return mark;
}

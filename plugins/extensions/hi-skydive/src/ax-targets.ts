import { controlRows } from './actions.js';
import type { Target } from './driver.js';
import { normalize } from './windows.js';
import { object, type Fields } from './stdio.js';

export type AXLabel = { row: number; names: string[] };
export type AXTarget = AXLabel & { identity?: string };

const actionable =
  /^AX(?:Button|CheckBox|RadioButton|Tab|TabButton|Link|Switch|DisclosureTriangle|PopUpButton|TextField|SearchField|TextArea|ComboBox|Entry)$/i;

function names(element: Fields) {
  const labels = [element.title, element.label, element.description, element.placeholder]
    .filter(
      (v): v is string =>
        typeof v === 'string' && v.length <= 120 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(v),
    )
    .map(normalize)
    .filter(Boolean);
  if (
    element.role === 'AXSearchField' ||
    (element.subrole === 'AXSearchField' && /^(AXTextField|AXComboBox)$/.test(String(element.role)))
  )
    labels.push('search', '搜索', 'search field', '搜索框');
  return [...new Set(labels)];
}

export function namedControl(element: Fields) {
  return (
    typeof element.role === 'string' &&
    actionable.test(element.role) &&
    element.enabled === true &&
    names(element).length > 0
  );
}

function bounds(frame: unknown) {
  if (!frame || typeof frame !== 'object') return;
  const { x, y, w, h } = frame as Fields;
  if (
    typeof x === 'number' &&
    typeof y === 'number' &&
    typeof w === 'number' &&
    typeof h === 'number' &&
    [x, y, w, h].every(Number.isFinite) &&
    w > 0 &&
    h > 0
  )
    return { x, y, w, h };
}

// A registry token locates a row in one snapshot only. Keep a separate
// window-relative identity to compare two independent reads before input.
export function localBounds(target: Target, root: Fields, item: Fields) {
  const win = bounds(root.frame),
    rect = bounds(item.frame);
  if (!win || !rect || win.w !== target.windowSize?.width || win.h !== target.windowSize.height)
    return;
  const { w, h } = rect,
    x = rect.x - win.x,
    y = rect.y - win.y;
  if (x >= 0 && y >= 0 && x + w <= win.w && y + h <= win.h) return { x, y, w, h };
}

export function readElements(data: Fields, previous?: ReadonlyMap<number, Fields>) {
  if (!Array.isArray(data.elements)) return;
  const elements = new Map(previous);
  const updated = new Set<number>();
  for (const raw of data.elements) {
    const el = object(raw);
    const i = el.element_index;
    if (
      typeof i !== 'number' ||
      !Number.isSafeInteger(i) ||
      i < 0 ||
      updated.has(i) ||
      el.element_token !== data.snapshot_id + ':' + i
    )
      return new Map<number, Fields>();
    updated.add(i);
    // A later delta can reuse metadata, never a token from an older snapshot.
    const { element_token: _token, ...metadata } = el;
    elements.set(i, metadata);
  }
  return elements;
}

export function axTargets(
  elements: ReadonlyMap<number, Fields>,
  target: Target,
  controls: string,
  partial: boolean,
) {
  const rows = new Map<number, string>();
  for (const line of controlRows(controls)) {
    const row = Number(line.slice(1, line.indexOf(']')));
    if (rows.has(row)) return [];
    rows.set(row, line);
  }
  const roots = [...elements.values()].filter(
    (e) => e.role === 'AXWindow' && rows.has(Number(e.element_index)),
  );
  const root = roots.length === 1 ? roots[0] : undefined;
  const result: AXTarget[] = [];
  let budget = 8000;
  const seen = new Set<string>(),
    repeated = new Set<string>();
  for (const [row, el] of elements) {
    if (
      typeof el.role !== 'string' ||
      !actionable.test(el.role) ||
      el.is_password === true ||
      el.enabled === false ||
      el.hidden === true
    )
      continue;
    const parent = typeof el.parent_index === 'number' ? elements.get(el.parent_index) : undefined;
    // AppKit search fields can expose an embedded magnifier with the
    // same name. It is part of the editor, not a second search field.
    if (
      el.role === 'AXButton' &&
      parent?.subrole === 'AXSearchField' &&
      names(el).some((name) => names(parent).includes(name))
    )
      continue;
    const labels = names(el);
    // Include duplicates beyond the text budget when deciding uniqueness.
    for (const name of labels) {
      if (seen.has(name)) repeated.add(name);
      seen.add(name);
    }
    const line = rows.get(row);
    if (
      !line ||
      !labels.length ||
      line.includes('enabled=false') ||
      /^\[\d+\] (\w+)/.exec(line)?.[1] !== el.role
    )
      continue;
    const box = root && localBounds(target, root, el);
    const anchored =
      box &&
      el.enabled === true &&
      parent &&
      parent.enabled !== false &&
      !parent.is_password &&
      parent.hidden !== true;
    if (partial && !anchored) continue;
    const length = JSON.stringify({ row, names: labels }).length + 1;
    if (length > budget) continue;
    budget -= length;
    result.push({
      row,
      names: labels,
      ...(anchored && {
        identity: JSON.stringify([
          box,
          el.role,
          el.subrole,
          el.automation_id,
          labels,
          el.parent_index,
          parent.role,
          parent.automation_id,
          parent.title,
          parent.label,
          el.actions,
          el.selected,
          el.value,
        ]),
      }),
    });
  }
  for (const entry of result) entry.names = entry.names.filter((name) => !repeated.has(name));
  return result.filter((e) => e.names.length);
}

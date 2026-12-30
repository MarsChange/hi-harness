import { axTargets, readElements, type AXTarget } from './ax-targets.js';
import { normalize } from './windows.js';
import { controlRows, type Action } from './actions.js';
import type { Target } from './driver.js';
import { positive, type Fields } from './stdio.js';

export type AXState = {
  controls: string;
  revision: number;
  change: 'full' | 'diff' | 'no_change';
  delta?: string;
  focused?: string;
  partial: boolean;
  targets?: AXTarget[];
  protected?: boolean;
};

const editable = /^(?:AX)?(?:textfield|searchfield|textarea|combobox|entry)$/iu;

export function focusedEditableRow(controls: string, focus?: string) {
  const match = focus && /^\[(\d+)\] (\w+)\b/.exec(focus);
  if (match && editable.test(match[2]!) && controlRows(controls).includes(focus))
    return Number(match[1]);
}

export function protectedControls(controls: string) {
  return /AXSecureTextField|AXProtectedContent/iu.test(controls);
}

export function windowTree(tree: string) {
  // AXChildren may enumerate the application menu before its window. Skip
  // the entire menu, including flattened items, until a window root returns.
  if (!tree.includes('AXMenuBar')) return tree.trimEnd();
  let menu = false;
  return tree
    .split('\n')
    .filter((line) => {
      const root = /^- (?:\[\d+\] )?(AX\w+)\b/.exec(line)?.[1];
      if (root === 'AXMenuBar') menu = true;
      if (root === 'AXWindow' || root === 'AXSheet' || root === 'AXDialog') menu = false;
      return !menu;
    })
    .join('\n')
    .trimEnd();
}

export function windowControls(tree: string) {
  const lines = windowTree(tree).split('\n').map(compactRow);
  const text = lines.join('\n');
  if (text.length <= 8000) return { controls: text, clipped: false };
  // Keep whole editable rows even when long static content precedes them.
  // Never splice into a multiline value or renumber a native element.
  let end = Math.max(0, text.lastIndexOf('\n', 8000));
  // Quoted multiline content may itself contain text resembling an AX row.
  if (lines.some((line) => (line.match(/"/g)?.length ?? 0) % 2))
    return { controls: text.slice(0, end), clipped: true };
  const tail = controlRows(text.slice(end)).filter(
    (line) =>
      /^\[\d+\] AX(?:TextField|SearchField|TextArea|ComboBox)\b/.test(line) &&
      !line.includes('\n') &&
      line.length <= 512,
  );
  let fields = '';
  for (const line of tail) {
    if (fields.length + line.length + 3 > 2048) break;
    fields += '\n- ' + line;
  }
  if (fields) end = Math.max(0, text.lastIndexOf('\n', 8000 - fields.length));
  return { controls: text.slice(0, end) + fields, clipped: true };
}

// The Live writer removes standalone action catalogues. Never remove a flag
// such as enabled=false, a quoted value or a row number from the comparison.
export function compactRow(line: string) {
  return line.replace(/ \[actions=\[[^\[\]"]*\]\](?= @\([\d, )x-]+$|$)/, '');
}

type ListItem = {
  row: number;
  indent: number;
  label: string;
  parent: ListItem | undefined;
  disabled: boolean;
};

// Static text is evidence for a selectable container, never a click target
// by itself. Only real nesting supplies context. A flattened outline needs
// the image to distinguish identical labels under different headings.
export function listItems(text: string) {
  const items: ListItem[] = [];
  const stack: ListItem[] = [];
  for (const line of text.split('\n')) {
    if ((line.match(/"/g)?.length ?? 0) % 2) return [];
    const part = /^(\s*)- (?:\[(\d+)\] )?(AX\w+)\b(.*)$/.exec(line);
    if (!part) continue;
    const indent = part[1]!.length;
    while (stack.length && stack.at(-1)!.indent >= indent) stack.pop();
    const parent = stack.at(-1);
    const value = /^(?: =)? "([^"\n]{1,120})"|^ \(([^()\n]{1,120})\)/u.exec(part[4]!);
    const label = normalize(value?.[1] ?? value?.[2] ?? '');
    if (
      (part[3] === 'AXStaticText' || (!part[2] && part[3] === 'AXCell')) &&
      parent &&
      !parent.label &&
      !line.includes('enabled=false')
    ) {
      parent.label = label;
    } else if (part[2] && /^AX(?:Row|Cell|ListItem)$/.test(part[3]!)) {
      const disabled = parent?.disabled === true || line.includes('enabled=false');
      const item = { row: Number(part[2]), indent, label, parent, disabled };
      stack.push(item);
      if (Number.isSafeInteger(item.row) && !disabled) items.push(item);
    }
  }
  return items;
}

// Registry snapshots and Live views are distinct. Only target rows whose
// identity and complete displayed contents survive the Live writer's compaction.
export function sameRows(baseline: string, current: string, actions: Action[]) {
  const before = controlRows(baseline);
  const after = controlRows(current);
  return actions.every((action) => {
    if (!('row' in action)) return false;
    const prefix = '[' + action.row + '] ';
    const original = before.filter((line) => line.startsWith(prefix));
    const fresh = after.filter((line) => line.startsWith(prefix));
    if (original.length !== 1 || fresh.length !== 1 || original[0] !== fresh[0]) return false;
    // A cell can get its name from an unnumbered child and its meaning
    // from a parent. The Live writer flattens indentation, not list order.
    if (/\] AX(?:Cell|Row|ListItem)\b/.test(original[0]!)) {
      const flat = (tree: string) => tree.replace(/^ +(?=- )/gm, '');
      return flat(baseline) === flat(current);
    }
    return true;
  });
}

type Baseline = {
  pid: number;
  window: number;
  snapshot: string;
  revision: number;
  controls: string;
  targets?: AXTarget[];
  elements?: ReadonlyMap<number, Fields>;
};
type Read = (since?: string) => Promise<Fields>;

// Only apply in-place replacements with matching structured identities.
// Insertions, removals, multiline values and shifted ranges need a new
// authoritative tree. Never infer an actionable index from delta text.
function replaceRows(data: Fields, previous: Baseline, snapshot: string) {
  const counts = data.diff_counts as Fields | undefined;
  if (!counts) return;
  if (
    counts.added !== 0 ||
    counts.removed !== 0 ||
    typeof data.tree_diff !== 'string' ||
    !Array.isArray(data.elements) ||
    data.elements.length !== counts.changed ||
    !data.elements.length ||
    data.tree_diff.length > 16000
  )
    return;
  const changes = data.tree_diff.split('\n').slice(1);
  if (changes.length !== counts.changed) return;
  const rows = previous.controls.split('\n');
  const positions = new Map<number, number>();
  for (const [i, row] of rows.entries()) {
    const id = /^\s*- \[(\d+)\] /.exec(row)?.[1];
    if (!id) continue;
    if (positions.has(Number(id))) return;
    positions.set(Number(id), i);
  }
  const elements = new Map(data.elements.map((e) => [e?.element_index, e]));
  const replacements: string[] = [];
  const seen = new Set<number>();
  for (const line of changes) {
    const match = /^~ \[(\d+)\] (\w+)\b/.exec(line);
    if (!match || (line.match(/"/g)?.length ?? 0) % 2) return;
    const index = Number(match[1]);
    if (!Number.isSafeInteger(index) || seen.has(index)) return;
    seen.add(index);
    const item = elements.get(index);
    if (
      !item ||
      item.role !== match[2] ||
      item.is_password === true ||
      item.element_token !== snapshot + ':' + index
    )
      return;
    const prefix = '- [' + index + '] ';
    const position = positions.get(index);
    if (position === undefined) return;
    const old = rows[position];
    if (
      !old ||
      (old.match(/"/g)?.length ?? 0) % 2 ||
      old.trimStart().slice(prefix.length).split(' ', 1)[0] !== item.role
    )
      return;
    const replacement = compactRow(line.slice(2));
    rows[position] = old.slice(0, old.indexOf(prefix)) + '- ' + replacement;
    replacements.push('~ ' + replacement);
  }
  const controls = rows.join('\n');
  if (controls.length > 8000) return;
  return { controls, delta: replacements.join('\n') };
}

// One driver process and one window own the baseline. Snapshot IDs never
// leave the driver. Even a no-change read renews element tokens.
export class AXHistory {
  private baseline: Baseline | undefined;
  clear() {
    this.baseline = undefined;
  }

  async read(
    target: Target,
    read: Read,
    reset: boolean,
    checkFocus = false,
  ): Promise<AXState | undefined> {
    let previous = reset ? undefined : this.baseline;
    if (previous && (previous.pid !== target.pid || previous.window !== target.window))
      previous = undefined;
    this.clear();
    for (;;) {
      const data = await read(previous?.snapshot);
      if (data.pid !== target.pid || data.window_id !== target.window) throw Error('target_lost');
      if (data.status === 'refused') throw Error('refused');
      const snapshot = data.snapshot_id;
      if (data.degraded === true || snapshot == null) return;
      if (typeof snapshot !== 'string' || !/^s[0-9a-f]{8}$/.test(snapshot)) throw Error('protocol');
      const revision = positive(data.ui_tree_revision);
      const partial = data.truncated === true;
      let state: AXState;
      let elements: ReadonlyMap<number, Fields> | undefined;
      if (typeof data.tree_markdown === 'string') {
        const { controls, clipped } = windowControls(data.tree_markdown);
        state = {
          controls,
          ...(protectedControls(data.tree_markdown) && { protected: true }),
          revision,
          change: 'full',
          partial: partial || clipped,
        };
        elements = readElements(data);
      } else if (
        previous &&
        data.since === previous.snapshot &&
        !partial &&
        data.since_status === 'no_change' &&
        revision === previous.revision
      ) {
        const { controls } = previous;
        elements = previous.elements;
        state = {
          controls,
          revision,
          change: 'no_change',
          delta: '',
          partial,
          ...(previous.targets && { targets: previous.targets }),
        };
      } else if (previous) {
        const update =
          data.since === previous.snapshot &&
          !partial &&
          data.since_status === 'diff' &&
          revision > previous.revision &&
          replaceRows(data, previous, snapshot);
        if (!update) {
          previous = undefined;
          continue;
        }
        state = { ...update, revision, change: 'diff', partial };
        if (previous.elements) elements = readElements(data, previous.elements);
      } else throw Error('protocol');
      if (elements && !state.targets) {
        if ([...elements.values()].some((e) => e.is_password === true)) state.protected = true;
        state.targets = axTargets(elements, target, state.controls, state.partial);
      }
      // On macOS the native focus probe runs only for an empty diff.
      // Ask once against this exact snapshot, including for locally clipped trees.
      let baselineId = snapshot;
      let focused = data.focused_element;
      if (
        checkFocus &&
        !focused &&
        state.change !== 'no_change' &&
        !state.protected &&
        state.targets?.some(({ row }) => editable.test(String(elements?.get(row)?.role)))
      ) {
        const probe = await read(snapshot);
        if (probe.pid !== target.pid || probe.window_id !== target.window)
          throw Error('target_lost');
        if (probe.status === 'refused') throw Error('refused');
        if (
          probe.since === snapshot &&
          probe.since_status === 'no_change' &&
          probe.ui_tree_revision === revision &&
          !probe.degraded &&
          typeof probe.snapshot_id === 'string' &&
          /^s[0-9a-f]{8}$/.test(probe.snapshot_id)
        ) {
          focused = probe.focused_element;
          baselineId = probe.snapshot_id;
        }
      }
      const focus = typeof focused === 'string' && /^\[(\d+)\] (\w+)/.exec(focused);
      if (focus) {
        const rows = controlRows(state.controls).filter((line) =>
          line.startsWith('[' + focus[1] + '] '),
        );
        if (rows.length === 1 && rows[0]!.split(' ')[1] === focus[2])
          state.focused = rows[0]!.slice(0, 256);
      }
      if (!state.partial && !state.protected)
        this.baseline = {
          pid: target.pid,
          window: target.window,
          snapshot: baselineId,
          revision,
          controls: state.controls,
          ...(state.targets && { targets: state.targets }),
          ...(elements && { elements }),
        };
      return state;
    }
  }
}

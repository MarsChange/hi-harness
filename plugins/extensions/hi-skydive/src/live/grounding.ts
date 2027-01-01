import type { AXLabel } from '../ax-targets.js';
import { focusedEditableRow, listItems } from '../ax.js';
import { controlRows, namedAXRow } from '../actions.js';
import { normalize } from '../windows.js';
import { LiveFailure, type LiveCommand, type LiveFrame, type LiveFrameSource } from './types.js';

// Decide from the current target, not the number of unrelated controls or
// whether another part of the window happens to contain a web view.
function controls(text: string, goal = '', ax?: { partial?: boolean; targets?: AXLabel[] }) {
  const labels = new Map<string, number | null>();
  const rows = controlRows(text);
  if (ax?.targets) {
    for (const { row, names } of ax.targets)
      for (const name of names) labels.set(name, labels.has(name) ? null : row);
  } else if (!ax?.partial)
    for (const line of rows) {
      const item = namedAXRow(line);
      if (
        !item ||
        line.includes('\n') ||
        !/^(?:AX)?(?:button|checkbox|radiobutton|tab|tabbutton|link|switch|disclosuretriangle|popupbutton|textfield|searchfield|textarea|combobox|entry)$/iu.test(
          item.role,
        ) ||
        item.names.some((name) => !name || name.length > 120)
      )
        continue;
      const [label] = item.names;
      if (!label) continue;
      const key = normalize(label);
      labels.set(key, labels.has(key) ? null : item.row);
    }
  if (ax?.partial || !rows.length || !/AX(?:Row|Cell|ListItem)\b/.test(text)) return labels;
  const matches = new Map<string, number | null>();
  const nonList = new Set(labels.keys());
  const request = normalize(goal);
  for (const item of listItems(text)) {
    if (!item.label) continue;
    labels.set(item.label, labels.has(item.label) ? null : item.row);
    for (let parent = item.parent; parent; parent = parent.parent) {
      if (parent.label && parent.label !== item.label && request.includes(parent.label)) {
        matches.set(item.label, matches.has(item.label) ? null : item.row);
        break;
      }
    }
  }
  for (const [label, row] of matches) {
    if (row !== null && !nonList.has(label) && request.includes(label)) labels.set(label, row);
  }
  return labels;
}

function relevantTargets(
  goal: string,
  text: string,
  ax?: { partial?: boolean; targets?: AXLabel[] },
) {
  if (/securetextfield|protectedcontent/iu.test(text)) return [];
  const request = normalize(goal);
  const relevant = [...controls(text, goal, ax)].filter(
    ([label]) => label && request.includes(label),
  );
  return relevant.every(([, row]) => row !== null) ? relevant.map(([label]) => label) : [];
}

export function useAccessibility(...args: Parameters<typeof relevantTargets>) {
  return relevantTargets(...args).length > 0;
}

// A persistent toolbar or editor can still match the original request after
// the model needed pixels elsewhere. Retry AX for a new target or editor focus.
export class ObservationRoute {
  #insufficient: { labels: Set<string>; focused?: string } | undefined;
  constructor(private readonly goal: string) {}

  preferAX({ controls, ax }: LiveFrame) {
    const labels = relevantTargets(this.goal, controls, ax);
    if (!labels.length) return false;
    const prior = this.#insufficient;
    if (prior && labels.every((label) => prior.labels.has(label))) {
      const newEditor =
        ax?.focused !== prior.focused && focusedEditableRow(controls, ax?.focused) !== undefined;
      if (!newEditor) return false;
    }
    this.#insufficient = undefined;
    return true;
  }

  requestVision({ controls, ax }: LiveFrame) {
    this.#insufficient = {
      labels: new Set(relevantTargets(this.goal, controls, ax)),
      ...(ax?.focused && { focused: ax.focused }),
    };
  }
}

function rowCommand(row: number): LiveCommand {
  return { kind: 'gui', verb: 'click_row', args: { row }, raw: 'click_row ' + row };
}
function click(x: number, y: number): LiveCommand {
  return { kind: 'gui', verb: 'click', args: { x, y }, raw: 'click ' + x + ' ' + y };
}

// The crop model has one job. It can refine a proposed left click or decline.
// It cannot change the gesture, type text or address another window.
export async function ground(
  command: LiveCommand,
  frame: LiveFrame,
  axOnly: boolean,
  frames: LiveFrameSource,
  locate: (frame: LiveFrame, label: string) => Promise<string>,
  goal: string,
): Promise<LiveCommand | undefined> {
  const { verb, args } = command;
  if (frame.ax?.menu && verb === 'press' && args.key === 'escape') return command;
  // The executor will request a new decision. Do not spend a crop call on a read-only view.
  if (frame.readOnly && command.kind === 'gui') return command;
  if (axOnly && verb === 'type') {
    // A caret without a matching, current editable row needs visual evidence.
    const row = focusedEditableRow(frame.controls, frame.ax?.focused);
    if (row === undefined || /[\r\n]/.test(String(args.text))) return;
    if (![...controls(frame.controls, goal, frame.ax).values()].includes(row)) return;
    return { ...command, args: { ...args, row } };
  }
  if (verb === 'click_row') {
    const row = Number(args.row);
    if (axOnly && ![...controls(frame.controls, goal, frame.ax).values()].includes(row)) return;
    return command;
  }
  let x = Number(args.x),
    y = Number(args.y),
    target = String(args.text ?? '');
  if (verb === 'click_label') {
    const name = normalize(target);
    const row = controls(frame.controls, axOnly ? goal : '', frame.ax).get(name);
    if (typeof row === 'number') return rowCommand(row);
    if (row === null || axOnly) return;
    const hits = frame.labels.filter((l) => normalize(l.text) === name);
    if (hits.length !== 1) return;
    const hit = hits[0]!;
    x = hit.x;
    y = hit.y;
    if (hit.confidence >= 0.9 && hit.height >= 24 && hit.width >= 24) return click(x, y);
  } else if (axOnly) {
    if (verb === 'vision' || command.kind === 'gui') return;
    return command;
  } else if (verb === 'click') {
    // Automatically refine a tiny label only when its box is unambiguous.
    const hits = frame.labels.filter(
      (l) => Math.abs(x - l.x) <= l.width / 2 && Math.abs(y - l.y) <= l.height / 2,
    );
    if (
      hits.length !== 1 ||
      (frame.width <= 512 && frame.height <= 384) ||
      (hits[0]!.width >= 24 && hits[0]!.height >= 24)
    )
      return command;
    target = hits[0]!.text;
  } else if (verb !== 'locate') return command;
  const crop = await frames.crop(frame, x, y);
  const answer = (await locate(crop.frame, target)).trim();
  if (answer === 'noop') return;
  const point = /^click (\d{1,4}) (\d{1,4})$/.exec(answer);
  if (!point) throw new LiveFailure('invalid_grounding');
  const cx = Number(point[1]),
    cy = Number(point[2]);
  if (cx >= crop.frame.width || cy >= crop.frame.height) throw new LiveFailure('invalid_point');
  return click(cx + crop.left, cy + crop.top);
}

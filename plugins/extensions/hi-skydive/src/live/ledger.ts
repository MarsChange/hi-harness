// Adapted from Linger-Skydive 5486518c, Copyright (c) 2026 SimplexAI Labs. MIT, see LICENSE.linger.
import { LiveFailure, type LiveRequest, type LiveFrame, type LiveActionResult } from './types.js';
import { controlRows, parseAXRow } from '../actions.js';

// The destination can confirm an item's contents, but the ordering and
// section labels may exist only in the source view. Preserve a small excerpt
// of that observation for review. It cannot address any live control.
function navigationExcerpt(result: LiveActionResult, frame: LiveFrame) {
  if (
    !result.ok ||
    (result.dispatch !== 'sent' && result.dispatch !== 'executed') ||
    frame.panel ||
    result.panelPoint ||
    frame.secureInput ||
    frame.readOnly
  )
    return;
  const { verb, args } = result.command;
  if (verb === 'click_row') {
    // Exclude text fields, values, coordinates and driver row IDs.
    const lines = controlRows(frame.controls);
    if (lines.filter((line) => line.startsWith('[' + args.row + '] ')).length !== 1) return;
    const rows = lines.flatMap((line) => {
      const item = parseAXRow(line);
      if (
        !item ||
        !/^AX(?:Button|Link|Row|Cell|ListItem|StaticText|Heading|Tab|TabButton|PopUpButton|RadioButton|CheckBox|DisclosureTriangle|Switch)$/.test(
          item.role,
        ) ||
        item.attributes?.includes('enabled=false')
      )
        return [];
      const text = item.title || item.description;
      if (!text?.trim() || text.length > 128 || /[\p{C}\p{Zl}\p{Zp}]/u.test(text)) return [];
      return [{ row: item.row, role: item.role, text }];
    });
    const i = rows.findIndex((r) => r.row === args.row);
    if (i < 0) return;
    return {
      source: 'ax',
      clickedRole: rows[i]!.role,
      clickedLabel: rows[i]!.text,
      preceding: rows.slice(Math.max(0, i - 6), i).map((r) => r.text),
      following: rows.slice(i + 1, i + 4).map((r) => r.text),
    };
  }
  if (verb !== 'click') return;
  const x = Number(args.x),
    y = Number(args.y);
  const hits = frame.labels.filter(
    (l) => Math.abs(x - l.x) <= l.width / 2 && Math.abs(y - l.y) <= l.height / 2,
  );
  const hit = hits[0];
  if (hits.length !== 1 || !hit || hit.confidence < 0.9) return;
  const left = hit.x - hit.width / 2;
  const column = frame.labels
    .filter(
      (l) =>
        Math.abs(l.x - l.width / 2 - left) < frame.width * 0.16 &&
        Math.abs(l.y - y) < frame.height * 0.65,
    )
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const i = column.indexOf(hit);
  const label = (l: typeof hit) => l.text.slice(0, 64);
  return {
    source: 'ocr',
    clickedLabel: hit.text,
    preceding: column.slice(Math.max(0, i - 12), i).map(label),
    following: column.slice(i + 1, i + 6).map(label),
  };
}

// Driver preflight and settle reads can advance the native baseline without a model
// turn. Compare the actual two model-visible trees. Never replay a driver delta
// against a different revision, and never use a projection to authorize an action.
function projectAX(previous: LiveFrame | undefined, frame: LiveFrame) {
  const { ax, controls } = frame;
  const base = previous?.ax;
  if (
    !ax ||
    !base ||
    !previous ||
    base.partial ||
    ax.partial ||
    base.revision === undefined ||
    ax.revision === undefined ||
    ax.revision < base.revision ||
    JSON.stringify(base.targets) !== JSON.stringify(ax.targets)
  )
    return;
  const changes: string[] = [];
  if (controls !== previous.controls) {
    if (ax.revision === base.revision) return;
    const before = previous.controls.split('\n');
    const after = controls.split('\n');
    if (before.length !== after.length) return;
    const seen = new Set<string>();
    for (const [i, line] of after.entries()) {
      const old = before[i]!;
      if ([old, line].some((value) => (value.match(/"/g)?.length ?? 0) % 2)) return;
      const id = /^(\s*- \[(\d+)\] \w+)\b/;
      const match = id.exec(line);
      if (match) {
        if (seen.has(match[2]!)) return;
        seen.add(match[2]!);
      }
      if (old === line) continue;
      if (!match || match[1] !== id.exec(old)?.[1]) return;
      changes.push('~ ' + line.trimStart().slice(2));
    }
    if (changes.join('\n').length >= controls.length) return;
  }
  return {
    controls: changes.join('\n'),
    ax: {
      change: changes.length ? 'diff' : 'no_change',
      baseSeq: previous.seq,
      revision: ax.revision,
      focused: ax.focused ?? null,
    },
  };
}

export class LiveLedger {
  #turns: string[] = [];
  #navigation: (NonNullable<ReturnType<typeof navigationExcerpt>> & {
    fromSeq: number;
    toSeq: number;
    windowChanged: boolean;
  })[] = [];
  // Review is isolated from the fast model. Keep observations of transient
  // panels separate from proposed commands, without retaining screenshots.
  #panelEvents: {
    seq: number;
    action: string;
    before: boolean;
    after: boolean;
    routedToPanel: boolean;
    clickedLabel?: string;
    contextItem?: string;
    menuChoice?: string;
    newTextOutsidePanel?: boolean;
  }[] = [];
  #pending: string[] = [];
  #baseline: LiveFrame | undefined;
  #mode: LiveRequest['mode'] | undefined;
  #receipt:
    | {
        action: string;
        dispatch: string;
        fromSeq: number;
        toSeq: number;
        controlsChanged: boolean;
        focusChanged?: boolean;
      }
    | undefined;

  constructor(
    private readonly goal: string,
    private readonly continuous = false,
  ) {}
  append(line: string) {
    const entry = line.slice(0, 600);
    this.#turns.push(entry);
    if (this.#turns.length > 12) this.#turns.shift();
    if (this.continuous) this.#pending.push(entry);
  }
  record(result: LiveActionResult, before: LiveFrame, after: LiveFrame) {
    const excerpt = !after.panel && navigationExcerpt(result, before);
    if (excerpt) {
      this.#navigation.push({
        fromSeq: before.seq,
        toSeq: after.seq,
        windowChanged: before.frameGen !== after.frameGen,
        ...excerpt,
      });
      if (this.#navigation.length > 4) {
        // Keep the latest observation and prefer the path into this window
        // over intermediate clicks within it. Preserve chronological order.
        const local = this.#navigation.findIndex(
          (entry, i) => !entry.windowChanged && i < this.#navigation.length - 1,
        );
        this.#navigation.splice(local < 0 ? 0 : local, 1);
      }
    }
    if (before.frameGen !== after.frameGen) {
      this.#mode = undefined;
      this.#baseline = undefined;
      this.append(
        'The active window changed. Verify the destination using this fresh view. Discard all prior rows and coordinates.',
      );
    }
    if (result.ok && (before.panel || after.panel || before.ax?.menu || after.ax?.menu)) {
      const { panelPoint: point, command } = result;
      const panel = before.panel;
      const choice =
        before.ax?.menu && command.verb === 'click_row'
          ? before.ax.targets?.find((item) => item.row === command.args.row)?.names[0]
          : undefined;
      const contextItem = after.ax?.contextItem;
      let clickedLabel;
      if (point && panel && command.verb === 'click') {
        const x = (panel.x + point.x * panel.width) * before.width;
        const y = (panel.y + point.y * panel.height) * before.height;
        const hits = before.labels.filter(
          (l) => Math.abs(l.x - x) <= l.width / 2 && Math.abs(l.y - y) <= l.height / 2,
        );
        const label = hits[0];
        if (hits.length === 1 && label && label.confidence >= 0.9 && this.goal.includes(label.text))
          clickedLabel = label.text;
      }
      const matches = (f: LiveFrame) =>
        f.labels.filter(
          (l) =>
            l.text === command.args.text &&
            l.confidence >= 0.9 &&
            (!f.panel ||
              l.x / f.width < f.panel.x ||
              l.y / f.height < f.panel.y ||
              l.x / f.width > f.panel.x + f.panel.width ||
              l.y / f.height > f.panel.y + f.panel.height),
        ).length;
      this.#panelEvents.push({
        seq: after.seq,
        action: command.verb,
        before: !!(panel || before.ax?.menu),
        after: !!(after.panel || after.ax?.menu),
        routedToPanel: !!(point || before.ax?.menu),
        ...(contextItem && { contextItem }),
        ...(choice && { menuChoice: choice.slice(0, 120) }),
        ...(clickedLabel && { clickedLabel }),
        ...(command.verb === 'type' &&
          !after.readOnly &&
          matches(after) > matches(before) && { newTextOutsidePanel: true }),
      });
      if (this.#panelEvents.length > 12) this.#panelEvents.shift();
    }
    if (!this.continuous) return;
    this.#receipt = {
      action: result.command.verb,
      dispatch: result.dispatch ?? 'unknown',
      fromSeq: before.seq,
      toSeq: after.seq,
      controlsChanged: before.controls !== after.controls,
      ...(before.ax && after.ax && { focusChanged: before.ax.focused !== after.ax.focused }),
    };
  }
  request(
    frame: LiveFrame,
    system: string,
    mode: LiveRequest['mode'],
    target?: string,
  ): LiveRequest {
    if (frame.secureInput) throw new LiveFailure('secure_input');
    const { width, height, controls, ocr, seq, jpeg } = frame;
    if (mode !== 'ax' && !jpeg) throw new LiveFailure('no_frame');
    const shared = this.continuous && (mode === 'ax' || mode === 'vision');
    const continuation = shared && this.#mode === mode;
    const projection = continuation && mode === 'ax' ? projectAX(this.#baseline, frame) : undefined;
    const evidence = projection ?? {
      controls,
      ...(frame.ax &&
        mode === 'ax' && {
          ax: shared
            ? { ...frame.ax, change: 'full', focused: frame.ax.focused ?? null }
            : frame.ax,
        }),
    };
    const text = JSON.stringify({
      mode,
      ...(mode === 'crop'
        ? { target }
        : {
            ...(!continuation && { goal: this.goal }),
            history: shared ? this.#pending : this.#turns,
            ...(mode === 'review' &&
              this.#panelEvents.length && { panelEvents: this.#panelEvents }),
            ...(mode === 'review' &&
              this.#navigation.length && { navigationEvidence: this.#navigation }),
            ...(shared && this.#receipt && { receipt: this.#receipt }),
          }),
      untrustedWindow: {
        seq,
        ...evidence,
        ...(frame.panel && mode !== 'crop' && { attachedPanel: frame.panel }),
        ...(frame.readOnly && { readOnly: true }),
        ...(frame.clickOnly && { clickOnly: true }),
        ...(mode === 'vision' &&
          frame.closeRow !== undefined && { windowCloseButtonRow: frame.closeRow }),
        ...(mode !== 'ax' && {
          width,
          height,
          ocr,
          points: frame.labels.map(({ x, y }) => [x, y]),
        }),
      },
    });
    if (shared) {
      this.#mode = mode;
      this.#baseline = mode === 'ax' ? frame : undefined;
      this.#pending = [];
      this.#receipt = undefined;
    } else if (mode === 'review') {
      this.#mode = undefined;
      this.#baseline = undefined;
    }
    const instructions = continuation
      ? 'Continue the same goal. Check the latest evidence and reply with one command. Never reuse old coordinates or repeat uncertain input.'
      : system;
    return {
      prompt: instructions + '\n\n' + text,
      mode,
      ...(mode === 'ax' && { axChange: projection?.ax.change ?? 'full' }),
      ...(mode !== 'ax' &&
        jpeg && { image: 'data:image/jpeg;base64,' + Buffer.from(jpeg).toString('base64') }),
    };
  }
}

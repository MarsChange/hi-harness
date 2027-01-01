import { textLimit, type Action } from './actions.js';
import { object, type Fields } from './stdio.js';

type StepResult = {
  action: string;
  status: 'executed' | 'sent' | 'failed' | 'unattempted' | 'unknown_outcome';
};
export type WindowChange =
  | { next?: number; windows: number[]; uncertainAX?: true }
  | { previewUnavailable: true };
// Never copy raw journal payloads or identifiers to task diagnostics.
export type ClickReceipt = {
  requestedCount: 1 | 2 | 3;
  delivery: 'ax' | 'pointer' | 'unknown';
  dispatch: 'not_attempted' | 'dispatched' | 'verified' | 'unknown';
  requiresVerification: boolean;
  axOutcomeUnknown?: true;
  transientClosed?: true;
  missingReceipt?: true;
  windowDelta?: { opened: number; closed: number };
  focusChanged?: boolean;
  uiChanged?: boolean;
  panel?: 'opened' | 'closed' | 'replaced' | 'dismissed';
  recovered?: 'window_opened' | 'window_returned' | 'context_menu';
};
export type Outcome = {
  click?: ClickReceipt;
  status: 'executed' | 'sent' | 'denied' | 'unknown_outcome' | 'stale_view' | 'expect_failed';
  steps?: StepResult[];
  reobserve?: true;
  // Private hint only. The preview is never an input grant.
  previewWindow?: number;
  windowChange?: WindowChange;
  text?: string | null;
};
export function meta(result: Fields) {
  return object(object(result._meta)['ai.cua/live']);
}

export function pendingClick(name: Action['action']): ClickReceipt | undefined {
  if (!['click', 'double_click', 'triple_click', 'right_click', 'middle_click'].includes(name))
    return;
  return {
    requestedCount: name === 'double_click' ? 2 : name === 'triple_click' ? 3 : 1,
    delivery: 'unknown',
    dispatch: 'unknown',
    requiresVerification: true,
  };
}

export function clickReceipt(
  result: Fields,
  action: Action,
  outcome: Outcome,
): ClickReceipt | undefined {
  const name = action.action;
  const unknown = pendingClick(name);
  if (!unknown) return;
  const { requestedCount } = unknown;
  if (outcome.status === 'denied')
    return { ...unknown, dispatch: 'not_attempted', requiresVerification: false };
  const m = meta(result);
  const rows = m.timeline && object(m.timeline).steps;
  const step = Array.isArray(rows) && rows.length === 1 ? object(rows[0]) : undefined;
  if (m.missing_receipt === true) return { ...unknown, missingReceipt: true };
  if (
    m.requested !== 1 ||
    m.attempted !== 1 ||
    m.unattempted !== 0 ||
    m.missing_receipt !== false ||
    step?.action !== name
  )
    return unknown;
  // Older Live builds have the step journal but no typed delivery evidence.
  const detail = step.click === undefined ? undefined : object(step.click);
  if (
    detail &&
    (detail.requestedCount !== requestedCount ||
      (detail.delivery !== 'ax' && detail.delivery !== 'pointer' && detail.delivery !== 'unknown'))
  )
    return unknown;
  const delivery =
    detail?.delivery === 'ax' || detail?.delivery === 'pointer' ? detail.delivery : 'unknown';
  if (detail?.transientClosed === true) unknown.transientClosed = true;
  if (detail?.axOutcomeUnknown === true)
    return { ...unknown, delivery: 'ax', axOutcomeUnknown: true };
  if (
    step.ok !== true ||
    m.completed !== 1 ||
    (detail &&
      (detail.axOutcomeUnknown !== false ||
        (detail.dispatch !== 'verified' && detail.dispatch !== 'dispatched'))) ||
    (outcome.status === 'unknown_outcome' && !outcome.windowChange)
  )
    return { ...unknown, delivery };
  const verified = detail?.dispatch === 'verified' && outcome.status === 'executed';
  return {
    ...unknown,
    delivery,
    dispatch: verified ? 'verified' : 'dispatched',
    requiresVerification: !verified,
  };
}

function listedWindows(texts: string[]) {
  const prefix = 'Windows: ';
  const inventories = texts.filter((t) => t.startsWith(prefix));
  if (inventories.length !== 1) return;
  try {
    const listed = object(JSON.parse(inventories[0]!.slice(prefix.length)));
    const windows = Object.keys(listed).map(Number);
    if (windows.length && windows.every((id) => Number.isSafeInteger(id) && id > 0 && listed[id]))
      return windows;
  } catch {
    return;
  }
}

// A failed AXPress can still open a document. Only a complete single-attempt
// journal with a subsequent inventory change can trigger read-only reconciliation.
export function uncertainAXChange(
  result: Fields,
  window: number,
  view: number,
): WindowChange | undefined {
  const m = meta(result);
  if (
    result.isError !== true ||
    !Array.isArray(result.content) ||
    m.requested !== 1 ||
    m.attempted !== 1 ||
    m.completed !== 0 ||
    m.unattempted !== 0 ||
    m.missing_receipt !== false ||
    !m.timeline
  )
    return;
  const { steps, history, window_change_ms: change } = object(m.timeline);
  const step = Array.isArray(steps) && steps.length === 1 ? steps[0] : undefined;
  if (
    !history ||
    object(history).window !== window ||
    step?.action !== 'click' ||
    step.ok !== false ||
    !Number.isSafeInteger(step.start_ms) ||
    step.start_ms < 0 ||
    !Number.isSafeInteger(step.end_ms) ||
    step.end_ms < step.start_ms ||
    typeof change !== 'number' ||
    !Number.isSafeInteger(change) ||
    change < step.end_ms ||
    step.click?.delivery !== 'ax' ||
    step.click.dispatch !== 'unknown' ||
    step.click.requestedCount !== 1 ||
    step.click.axOutcomeUnknown !== true ||
    step.click.transientClosed === true
  )
    return;
  const texts = result.content
    .map((b) => object(b).text)
    .filter((t): t is string => typeof t === 'string');
  const entries = texts.filter((t) => t.startsWith('1. '));
  if (
    entries.length !== 1 ||
    !/^1\. click(?: \[\d+\])? error: action, ax_outcome_unknown: /.test(entries[0]!)
  )
    return;
  const windows = listedWindows(texts);
  if (!windows) return;
  if (m.window === null && m.view === null && !texts.some((t) => t.startsWith('Current view ')))
    return { windows, uncertainAX: true };
  if (
    typeof m.window === 'number' &&
    m.window !== window &&
    windows.includes(m.window) &&
    typeof m.view === 'number' &&
    Number.isSafeInteger(m.view) &&
    m.view > view &&
    texts.some((t) => t.startsWith('Current view ' + m.view + ' · window ' + m.window + '\n'))
  )
    return { windows, next: m.window, uncertainAX: true };
}

// The journal describes the action on the consumed view. Its window and
// view fields describe the NEXT preview, which can fail or show a popup.
// Only a complete single dispatch can proceed to a fresh focus check.
export function followUp(
  result: Fields,
  action: Action,
  window: number,
  view: number,
  parent?: number,
): { reobserve: boolean; change?: WindowChange } | undefined {
  const panelAction =
    action.action === 'click' ||
    (parent !== undefined &&
      (action.action === 'scroll' || (action.action === 'key' && action.key === 'escape'))) ||
    action.action === 'insert' ||
    action.action === 'type' ||
    (action.action === 'shortcut' && action.shortcut === 'find');
  const m = meta(result);
  if (
    !Array.isArray(result.content) ||
    !m.timeline ||
    m.requested !== 1 ||
    m.attempted !== 1 ||
    m.completed !== 1 ||
    m.unattempted !== 0 ||
    m.missing_receipt !== false
  )
    return;
  const { window_change_ms: change, steps, history } = object(m.timeline);
  const step = Array.isArray(steps) && steps.length === 1 ? steps[0] : undefined;
  if (
    (history != null && object(history).window !== window) ||
    step?.ok !== true ||
    step.action !== action.action ||
    !Number.isSafeInteger(step.end_ms) ||
    step.end_ms < 0
  )
    return;
  const texts = result.content
    .map((b) => object(b).text)
    .filter((v): v is string => typeof v === 'string');
  const entries = texts.filter((t) => t.startsWith('1. '));
  if (
    entries.length !== 1 ||
    !entries[0]!.startsWith('1. ' + action.action + ' ') ||
    !/^1\. \w+(?: \[\d+\])? (?:sent|ok(?: \((?:committed|read back)\))?)$/.test(entries[0]!)
  )
    return;
  const next = m.window;
  const noPreview = next === null && m.view === null;
  const changedAfter =
    typeof change === 'number' && Number.isSafeInteger(change) && change >= step.end_ms;
  if (noPreview && result.isError === true) {
    if (
      texts[0] !== '1/1 OK, 0 unattempted. Check effects before retrying.' ||
      texts.at(-1) !== 'preview unavailable. Observe again before deciding whether to retry.'
    )
      return;
    // WindowServer can be animating the new window when Live tries to
    // capture it. Only a post-dispatch change permits fresh discovery.
    return {
      reobserve: panelAction,
      ...(changedAfter &&
        !texts.some((t) => t.startsWith('Windows: ') || t.startsWith('Current view ')) && {
          change: { previewUnavailable: true },
        }),
    };
  }
  if (result.isError !== false || !changedAfter) return;
  const windows = listedWindows(texts);
  if (!windows) return;
  // Live cannot select a preview when a child closes and several windows
  // remain. Only a previously verified parent can resolve this case.
  if (noPreview) {
    if (
      windows.length > 1 &&
      !windows.includes(window) &&
      texts.includes('Choose one listed window with {"window":ID} before acting.')
    )
      return { reobserve: false, change: { windows } };
    return;
  }
  if (
    typeof next !== 'number' ||
    !windows.includes(next) ||
    next === window ||
    typeof m.view !== 'number' ||
    !Number.isSafeInteger(m.view) ||
    m.view <= view ||
    !texts.some((t) => t.startsWith('Current view ' + m.view + ' · window ' + next + '\n'))
  )
    return;
  return {
    reobserve: panelAction && (parent !== undefined ? next === parent : windows.includes(window)),
    change: { next, windows },
  };
}

// The timeline identifies attempted steps. Only the numbered journal entries
// distinguish a successful dispatch from an effect confirmed by the driver.
export function liveReceipt(result: Fields, names: string[], window: number): Outcome {
  const unknown: Outcome = { status: 'unknown_outcome' };
  const m = meta(result);
  const count = names.length;
  if (m.requested !== count) return unknown;
  const timeline = m.timeline ? object(m.timeline).steps : [];
  if (
    !Array.isArray(timeline) ||
    timeline.length > count ||
    m.attempted !== timeline.length ||
    m.unattempted !== count - timeline.length
  )
    return unknown;
  if (!timeline.length && m.completed === 0 && m.missing_receipt === false)
    return { status: 'denied', steps: names.map((action) => ({ action, status: 'unattempted' })) };
  if (m.window !== window || !Array.isArray(result.content)) return unknown;
  const texts = result.content
    .map((b) => object(b).text)
    .filter((t): t is string => typeof t === 'string');
  const uncertain = texts.some((t) => /^(Sent = outcome|Outcome) unconfirmed\./.test(t));
  const steps: StepResult[] = [];
  let completed = 0;
  for (const [i, action] of names.entries()) {
    if (i >= timeline.length) {
      steps.push({ action, status: 'unattempted' });
      continue;
    }
    const step = object(timeline[i]);
    if (step.action !== action) return unknown;
    if (step.ok !== true) {
      if (i !== timeline.length - 1) return unknown;
      steps.push({ action, status: step.ok === false ? 'failed' : 'unknown_outcome' });
      continue;
    }
    completed++;
    const entry = texts.find((t) => t.startsWith(i + 1 + '. ' + action + ' '));
    const sent = entry ? /^\d+\. \w+(?: \[\d+\])? sent\b/.test(entry) : uncertain;
    steps.push({ action, status: sent ? 'sent' : 'executed' });
  }
  if (m.completed !== completed) return unknown;
  // A failed expectation before the first write has no side effects. The
  // caller can inspect a fresh view without reopening the window picker.
  if (
    m.missing_receipt === false &&
    result.isError === true &&
    steps[timeline.length - 1]?.status === 'failed' &&
    names.slice(0, timeline.length).every((name) => name === 'expect')
  )
    return { status: 'expect_failed', steps };
  if (m.missing_receipt !== false || completed !== count || result.isError !== false)
    return { ...unknown, steps };
  if (!uncertain && !steps.some((s) => s.status === 'sent')) return { status: 'executed', steps };
  const prefix = 'Current view ' + m.view + ' · window ' + window + '\n';
  if (
    typeof m.view !== 'number' ||
    !Number.isSafeInteger(m.view) ||
    m.view <= 0 ||
    !texts.some((t) => t.startsWith(prefix))
  )
    return unknown;
  return { status: 'sent', steps };
}

export function extendedReceipt(result: Fields, action: Action['action']): Outcome {
  const receipt = extendedOutcome(result, action);
  const click = pendingClick(action);
  if (!click) return receipt;
  const data = result.structuredContent ? object(result.structuredContent) : {};
  const path = data.path;
  const axOutcomeUnknown = data.code === 'ax_outcome_unknown';
  const dispatch =
    receipt.status === 'denied'
      ? 'not_attempted'
      : receipt.status === 'executed'
        ? 'verified'
        : receipt.status === 'sent'
          ? 'dispatched'
          : 'unknown';
  receipt.click = {
    requestedCount: click.requestedCount,
    delivery:
      axOutcomeUnknown || path === 'ax' || path === 'ax_fg'
        ? 'ax'
        : typeof path === 'string' &&
            ['cgevent', 'cgevent_fg', 'cgevent_hid', 'appkit_activated', 'hid'].includes(path)
          ? 'pointer'
          : 'unknown',
    dispatch,
    requiresVerification: dispatch === 'unknown' || dispatch === 'dispatched',
    ...(axOutcomeUnknown && { axOutcomeUnknown: true }),
  };
  return receipt;
}

function extendedOutcome(result: Fields, action: Action['action']): Outcome {
  const unknown: Outcome = { status: 'unknown_outcome' };
  // The macOS desktop branch of buttonless click returns only a text
  // receipt on 0.86.0. It cannot verify the application's hover effect.
  if (
    action === 'hover' &&
    !result.structuredContent &&
    !result.isError &&
    Array.isArray(result.content) &&
    result.content.length === 1
  ) {
    const item = object(result.content[0]);
    if (
      item.type === 'text' &&
      typeof item.text === 'string' &&
      /^Moved the real desktop pointer to \(\d+\.\d, \d+\.\d\)\./.test(item.text)
    )
      return { status: 'sent' };
  }
  if (!result.structuredContent) return unknown;
  const data = object(result.structuredContent);
  if (data.code === 'ax_outcome_unknown') return unknown;
  if (data.effect === 'refused' || data.status === 'refused') return { status: 'denied' };
  if (result.isError || !Array.isArray(result.content)) return unknown;
  if (action === 'clipboard_read' || action === 'clipboard_write') {
    if (data.supported !== true || data.privacy_sensitive !== true) return unknown;
    if (action === 'clipboard_write')
      return data.written_type === 'text' ? { status: 'executed' } : unknown;
    if (data.text !== null && typeof data.text !== 'string') return unknown;
    if (data.text && data.text.length > textLimit) throw Error('clipboard_too_large');
    return { status: 'executed', text: data.text };
  }
  if (
    action === 'scroll' &&
    data.path === 'key_events' &&
    data.verified === false &&
    data.effect === undefined
  )
    return { status: 'sent' };
  if (data.effect === 'unverifiable' || data.effect === 'suspected_noop') return { status: 'sent' };
  return data.effect === 'confirmed' ? { status: 'executed' } : unknown;
}

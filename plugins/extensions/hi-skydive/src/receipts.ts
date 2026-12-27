import { textLimit, type Action } from './actions.js';
import { object, type Fields } from './stdio.js';

type StepResult = {
  action: string;
  status: 'executed' | 'sent' | 'failed' | 'unattempted' | 'unknown_outcome';
};
export type Outcome = {
  status: 'executed' | 'sent' | 'denied' | 'unknown_outcome' | 'stale_view' | 'expect_failed';
  steps?: StepResult[];
  text?: string | null;
};
export function meta(result: Fields) {
  return object(object(result._meta)['ai.cua/live']);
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

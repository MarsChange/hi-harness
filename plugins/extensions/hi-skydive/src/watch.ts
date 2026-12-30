import { randomUUID } from 'node:crypto';
import type { JsonValue, PluginHostContext } from '@hi-harness/plugin-sdk';
import { executable } from './device.js';
import type { Computer } from './computer.js';
import type { Target } from './driver.js';
import { localPeers } from './session.js';
import type { DriverSetup } from './setup.js';
import { Source, type Member } from './source.js';
import {
  choose,
  parseInspect,
  parseWatch,
  inspectOnce,
  validate,
  type Inspection,
  type Rule,
} from './vision.js';

type Call = Parameters<Parameters<PluginHostContext['tools']['register']>[1]>[0];
type Owner = { key: string; conversationId: string; goal: boolean; zh: boolean };
type Phase = 'watching' | 'stopped' | 'paused' | 'expired' | 'gap' | 'matched';
type Watch = {
  watchId: string;
  conversationId: string;
  goal: boolean;
  zh: boolean;
  rule: Rule;
  target: Target;
  phase: Phase;
  expiresAt: number;
  lastSeen: number;
  reason?: string;
  matchedAt?: number;
  notification?: string;
  requestId?: string;
  record?: string;
};
type Book = { rows: Watch[]; revision: number | null; saving: Promise<void>; failed: boolean };
type Active = { watch: Watch; member: Member; source: Source; key: string; timer: NodeJS.Timeout };
const known = new Set([
  'storage',
  'window_not_ready',
  'target',
  'target_lost',
  'timeout',
  'protocol',
  'version',
  'no_preview',
  'refused',
  'image',
  'ocr_failed',
  'app_not_found',
  'no_windows',
  'disconnected',
  'cancelled',
  'stopped',
  'expired',
]);
function reason(e: unknown) {
  return e instanceof Error && known.has(e.message) ? e.message : 'unavailable';
}
function summary(w: Watch) {
  const { target, conversationId, zh, ...publicFields } = w;
  return { ...publicFields, window: target.name };
}
function restore(value: JsonValue | undefined): Watch[] {
  if (!Array.isArray(value)) return [];
  // The stored state belongs to this plugin. A process restart never
  // restores a live grant or resends a notification with an unknown outcome.
  const rows = value as Watch[];
  for (const w of rows) {
    if (w.phase === 'watching') {
      w.phase = 'gap';
      w.reason = 'restart';
    }
    if (w.notification === 'pending') w.notification = 'unknown';
    if (w.record === 'pending') w.record = 'unknown';
  }
  return rows;
}

export class Observations {
  private books = new Map<string, Promise<Book>>();
  private active = new Map<string, Active>();
  private sources = new Map<string, Source>();
  private pending?: { key: string; watchId?: string; cancel: () => void } | undefined;
  private jobs = new Set<Promise<void>>();
  constructor(
    private setup: DriverSetup,
    private ctx: PluginHostContext,
    private factory = localPeers,
  ) {}
  private book(key: string) {
    let book = this.books.get(key);
    if (!book) {
      book = this.ctx.storage
        .get('watches-' + key)
        .then((record) => ({
          rows: restore(record?.value),
          revision: record?.revision ?? null,
          saving: Promise.resolve(),
          failed: false,
        }))
        .catch((e) => {
          this.books.delete(key);
          throw e;
        });
      this.books.set(key, book);
    }
    return book;
  }
  private save(key: string, b: Book) {
    b.saving = b.saving
      .then(async () => {
        const record = await this.ctx.storage.put({
          id: 'watches-' + key,
          expectedRevision: b.revision,
          value: structuredClone(b.rows),
        });
        b.revision = record.revision;
        b.failed = false;
      })
      .catch(() => {
        b.failed = true;
      });
    return b.saving;
  }
  private async report(key: string, b: Book, w: Watch) {
    const matched = w.phase === 'matched';
    await this.save(key, b);
    if (!matched) return;
    const messageKey = 'skydive-' + w.watchId;
    const text = w.zh
      ? 'Hi-Skydive · ' +
        w.target.name +
        (w.rule.text ? ' 检测到“' + w.rule.text + '”。' : ' 画面发生明显变化。') +
        ' 已停止观察。'
      : 'Hi-Skydive · ' +
        w.target.name +
        (w.rule.text ? ' detected “' + w.rule.text + '”.' : ' changed visibly.') +
        ' Watching has stopped.';
    if (w.goal) {
      try {
        await this.ctx.conversations.push({ conversationId: w.conversationId, messageKey, text });
        w.record = 'written';
      } catch {
        w.record = 'failed';
      }
    }
    try {
      if (!this.ctx.conversations.notify) throw Error('unavailable');
      const result = await this.ctx.conversations.notify({ messageKey, text });
      w.requestId = result.requestId;
      w.notification = result.status;
    } catch {
      w.notification = 'failed';
    }
    await this.save(key, b);
  }
  private finish(key: string, b: Book, w: Watch, phase: Phase, error?: unknown) {
    const a = this.active.get(w.watchId);
    if (!a || a.watch !== w) return;
    this.active.delete(w.watchId);
    clearTimeout(a.timer);
    a.member.local.close();
    if (a.source.leave(a.member)) this.sources.delete(a.key);
    w.phase = Date.now() >= w.expiresAt ? 'expired' : phase;
    if (w.phase === 'gap') w.reason = reason(error);
    if (w.phase === 'matched') {
      w.matchedAt = Date.now();
      w.notification = 'pending';
      if (w.goal) w.record = 'pending';
    }
    const job = this.report(key, b, w);
    this.jobs.add(job);
    void job.finally(() => this.jobs.delete(job));
  }
  cancelRead(key: string) {
    if (this.pending?.key === key && !this.pending.watchId) this.pending.cancel();
  }
  stop(key?: string) {
    if (this.pending && (!key || this.pending.key === key)) this.pending.cancel();
    for (const a of this.active.values()) {
      if (!key || a.key.startsWith(key + '/')) a.member.finish('stopped');
    }
  }
  async close() {
    this.stop();
    await Promise.all(this.jobs);
  }
  async state(key: string) {
    const b = await this.book(key);
    this.expire(key, b);
    return {
      watches: b.rows.map(summary),
      observing: this.pending?.key === key,
      storageError: b.failed,
    };
  }
  private expire(key: string, b: Book) {
    for (const w of b.rows)
      if (Date.now() >= w.expiresAt) {
        if (w.phase === 'watching') this.finish(key, b, w, 'expired');
        else if (w.phase === 'paused') {
          w.phase = 'expired';
          void this.save(key, b);
        }
      }
  }
  async invoke(
    call: Call,
    zh: boolean,
    key: string,
    inspect: boolean,
    computer?: Computer,
    autoSelect = false,
    attachImage?: (url: string) => void,
  ): Promise<JsonValue> {
    const origin = call.origin;
    if (
      !origin?.conversationId ||
      !origin.runId ||
      origin.runId !== call.runId ||
      origin.freshBackground ||
      origin.backgroundTask ||
      !(
        origin.trigger?.kind === 'human' ||
        (origin.goalSession && origin.trigger?.kind === 'session')
      ) ||
      this.ctx.request.delegationRef
    )
      return { status: 'interactive_run_required' };
    const owner = { key, zh, conversationId: origin.conversationId, goal: !!origin.goalSession };
    if (inspect) {
      let query: Inspection;
      try {
        query = parseInspect(call.input);
      } catch {
        return { status: 'invalid_input' };
      }
      const attach = query.image && origin.trigger?.kind === 'human' ? attachImage : undefined;
      if (query.image && !attach)
        return {
          status: 'image_unavailable',
          help: 'Check screenshot sharing and driver support. Use local OCR without image if needed.',
        };
      const bound = computer?.inspectBound(call, zh, key, query, attach);
      if (bound) return bound;
      return this.open(
        owner,
        query,
        undefined,
        undefined,
        autoSelect && origin.trigger?.kind === 'human',
        attach,
      );
    }
    return this.manage(key, call.input, owner);
  }
  async manage(key: string, input: unknown, owner?: Owner): Promise<JsonValue> {
    let args: ReturnType<typeof parseWatch>;
    try {
      args = parseWatch(input);
    } catch {
      return { status: 'invalid_input' };
    }
    const b = await this.book(key);
    this.expire(key, b);
    const rows = b.rows.filter(
      (w) => !owner || (w.conversationId === owner.conversationId && w.goal === owner.goal),
    );
    if (args.action === 'list') return { status: 'ok', watches: rows.map(summary) };
    if (args.action === 'start')
      return owner ? this.open(owner, args.rule, b) : { status: 'invalid_input' };
    const w = rows.find((w) => w.watchId === args.watchId);
    if (!w) return { status: 'not_found' };
    if (args.action === 'resume' && w.phase === 'paused') {
      return this.open(
        { key, conversationId: w.conversationId, goal: w.goal, zh: w.zh },
        w.rule,
        b,
        w,
      );
    }
    if (args.action === 'stop' && this.pending?.watchId === w.watchId) this.pending.cancel();
    if (args.action === 'stop' && w.phase === 'paused') {
      w.phase = 'stopped';
      await this.save(key, b);
    }
    if (w.phase === 'watching' && (args.action === 'stop' || args.action === 'pause')) {
      this.finish(key, b, w, args.action === 'stop' ? 'stopped' : 'paused');
      await b.saving;
    }
    return { status: w.phase, watch: summary(w) };
  }
  private async open(
    owner: Owner,
    query: Inspection | Rule,
    b?: Book,
    previous?: Watch,
    automatic = false,
    attach?: (url: string) => void,
  ): Promise<JsonValue> {
    const { key, conversationId, goal, zh } = owner;
    if (b && !this.ctx.conversations.notify) return { status: 'notifications_unavailable' };
    if (this.pending || this.setup.busy || this.ctx.signal.aborted) return { status: 'busy' };
    if (
      b &&
      !previous &&
      b.rows.filter((w) => w.phase === 'watching' || w.phase === 'paused').length >= 4
    )
      return { status: 'watch_limit' };
    let peers: ReturnType<typeof localPeers> | undefined;
    let source: Source | undefined;
    let member: Member | undefined;
    let transferred = false;
    let cancellation: 'stopped' | 'disconnected' | undefined;
    const cancel = (cause: 'stopped' | 'disconnected' = 'stopped') => {
      if (cancellation) return;
      cancellation = cause;
      if (!transferred) {
        peers?.driver.stop();
        peers?.local.close();
      }
    };
    const check = () => {
      if (cancellation || this.ctx.signal.aborted) throw Error(cancellation ?? 'stopped');
    };
    this.pending = { key, cancel, ...(previous ? { watchId: previous.watchId } : {}) };
    try {
      const checking = this.setup.begin('check', zh);
      if (this.setup.state.driver === 'building') return { status: 'building' };
      await checking;
      check();
      if (this.setup.state.driver !== 'available')
        return { status: 'setup_required', ...this.setup.state };
      peers = this.factory(
        executable,
        () => source?.dirty(),
        () => (source ? source.lost(Error('disconnected')) : cancel('disconnected')),
        (why) =>
          member
            ? member.finish(
                why === 'stopped' || why === 'paused' ? why : 'gap',
                Error('disconnected'),
              )
            : cancel(why === 'stopped' ? 'stopped' : 'disconnected'),
      );
      const { driver, local } = peers;
      await driver.initialize();
      check();
      const seconds = previous
        ? Math.ceil((previous.expiresAt - Date.now()) / 1000)
        : 'durationSeconds' in query
          ? query.durationSeconds
          : 0;
      if (seconds < 1 && previous) throw Error('expired');
      const target = await choose(
        driver,
        local,
        query,
        seconds,
        zh,
        goal,
        previous?.target,
        automatic,
        check,
      );
      check();
      if ('status' in target) return target;
      const expiresAt = previous?.expiresAt ?? Date.now() + seconds * 1000;
      await validate(local, target);
      check();
      if (!b || !('durationSeconds' in query)) {
        return await inspectOnce(driver, local, target, query, check, attach);
      }
      if (Date.now() >= expiresAt) throw Error('expired');
      const watch: Watch = previous ?? {
        watchId: randomUUID(),
        conversationId,
        goal,
        zh,
        rule: query,
        target: { pid: target.pid, window: target.window, name: target.app },
        phase: 'watching',
        expiresAt,
        lastSeen: 0,
      };
      const id = key + '/' + target.pid + '/' + target.window;
      const existing = this.sources.get(id);
      const shared = existing ?? new Source(driver, target);
      if (existing) driver.stop();
      else {
        source = shared;
        this.sources.set(id, shared);
      }
      watch.phase = 'watching';
      if (!previous) {
        b.rows.unshift(watch);
        if (b.rows.length > 24) {
          for (let i = b.rows.length - 1; i >= 0; i--) {
            const row = b.rows[i]!;
            if (
              row.phase === 'watching' ||
              row.phase === 'paused' ||
              row.notification === 'pending'
            )
              continue;
            b.rows.splice(i, 1);
            break;
          }
        }
      }
      const live: Member = {
        local,
        rule: query,
        current: () => {
          if (this.active.get(watch.watchId)?.member !== live) return false;
          if (Date.now() < expiresAt && !this.ctx.signal.aborted) return true;
          live.finish('gap', Error('stopped'));
          return false;
        },
        seen: (time) => {
          watch.lastSeen = time;
        },
        finish: (phase, error) => {
          if (this.active.get(watch.watchId)?.member === live)
            this.finish(key, b, watch, phase, error);
        },
      };
      member = live;
      const timer = setTimeout(() => live.finish('expired'), expiresAt - Date.now());
      timer.unref();
      this.active.set(watch.watchId, { watch, member: live, source: shared, key: id, timer });
      transferred = true;
      try {
        await shared.join(live);
        if (live.current()) {
          await this.save(key, b);
          if (b.failed) live.finish('gap', Error('storage'));
        }
      } catch (e) {
        live.finish('gap', e);
      }
      return { status: watch.phase, watch: summary(watch) };
    } catch (e) {
      return { status: cancellation ?? reason(e) };
    } finally {
      if (!transferred && !cancellation) {
        peers?.driver.stop();
        peers?.local.close();
      }
      this.pending = undefined;
    }
  }
}

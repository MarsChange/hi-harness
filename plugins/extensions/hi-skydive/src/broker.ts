import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { PluginHostContext } from '@hi-harness/plugin-sdk';
import type { Actor, Target } from './driver.js';
import { object, positive, type Peer } from './stdio.js';

type Result =
  | 'denied'
  | 'dispatched'
  | 'executed'
  | 'verified'
  | 'inconclusive'
  | 'unknown_outcome';
type Entry = { id: string; at: number; result: Result; before: number; after: number | null };
type Session = {
  local: Peer;
  target: Target;
  observe(target: Target): Promise<Actor>;
  play(target: Target, actor: Actor): Promise<'executed' | 'unknown_outcome' | 'denied'>;
  active(): boolean;
};

export async function readPlayer(local: Peer) {
  const s = await local.request('state');
  const progress = s.progress;
  if (typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0)
    throw Error('protocol');
  return {
    turn: positive(s.turn),
    progress,
    paused: s.paused === true,
    playing: s.playing === true,
    approved: s.approved === true,
    consumed: s.consumed === 0 ? 0 : positive(s.consumed),
  };
}

// One broker per activation. The native helper also locks across assistants and runtimes.
export class Broker {
  private history: Entry[] = [];
  private revision: number | null = null;
  busy = false;
  private used = new WeakMap<Peer, number>();
  constructor(private store: PluginHostContext['storage']) {}
  async load() {
    const record = await this.store.get('actions');
    if (!record) return;
    if (!Array.isArray(record.value)) throw Error('journal');
    this.revision = record.revision;
    let recovered = false;
    this.history = record.value.map((value) => {
      const row = object(value) as Entry;
      if (row.result === 'dispatched' || row.result === 'executed') {
        recovered = true;
        return { ...row, result: row.result === 'dispatched' ? 'unknown_outcome' : 'inconclusive' };
      }
      return row;
    });
    if (recovered) await this.save(this.history);
  }
  private async save(next: Entry[]) {
    const record = await this.store.put({
      id: 'actions',
      expectedRevision: this.revision,
      value: next,
    });
    this.revision = record.revision;
    this.history = next;
  }
  get latest() {
    return this.history[0] ?? null;
  }
  eligible(local: Peer, turn: number) {
    return !this.busy && turn > (this.used.get(local) ?? 0);
  }
  async run(session: Session, turn: number) {
    const { local, target, active } = session;
    if (!this.eligible(local, turn) || !active()) return;
    this.busy = true;
    this.used.set(local, turn);
    const entry: Entry = {
      id: randomUUID(),
      at: Date.now(),
      result: 'denied',
      before: 0,
      after: null,
    };
    const log = async (result: Result) => {
      const next = { ...entry, result };
      await this.save([next, ...this.history.filter((item) => item.id !== entry.id)].slice(0, 16));
    };
    let sent = false;
    try {
      const initial = await readPlayer(local);
      entry.before = initial.progress;
      if (!active() || initial.turn !== turn || !initial.paused || initial.playing)
        return await log('denied');
      const confirmation = await local.request('confirm', { turn }, 60000);
      if (!active() || confirmation.approved !== true) return await log('denied');
      const started = performance.now();
      const actor = await session.observe(target);
      if (!active() || !actor.play) return await log('denied');
      // Commit the intent before consuming a view. Never rebind an action to another view.
      await log('dispatched');
      const last = await readPlayer(local);
      if (
        !active() ||
        performance.now() - started > 4000 ||
        last.turn !== turn ||
        last.progress !== entry.before ||
        !last.approved ||
        !last.paused ||
        last.playing
      )
        return await log('denied');
      sent = true;
      const outcome = await session.play(target, actor);
      if (outcome !== 'executed') return await log(outcome);
      await log('executed');
      for (let i = 0; i < 6 && active(); i++) {
        await delay(250);
        if (!active()) break;
        const state = await readPlayer(local);
        if (state.turn !== turn) break;
        entry.after = state.progress;
        if (state.consumed === turn && state.playing && state.progress >= entry.before + 0.2)
          return await log('verified');
      }
      await log('inconclusive');
    } catch {
      await log(sent ? 'unknown_outcome' : 'denied');
    } finally {
      try {
        if (active()) await local.request('release');
      } finally {
        this.busy = false;
      }
    }
  }
}

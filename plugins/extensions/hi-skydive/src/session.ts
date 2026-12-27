import { randomInt, randomUUID } from 'node:crypto';
import { device } from './device.js';
import { Broker, readPlayer } from './broker.js';
import { Driver, previewUri, type Target, type Actor } from './driver.js';
import { object, positive, stdio, type Fields, type Peer } from './stdio.js';

export function localPeers(path: string, updated: () => void, lost: (reason?: string) => void) {
  const driver = new Driver(
    stdio(
      path,
      ['mcp', '--direct'],
      (message) => {
        if (
          message.method === 'notifications/resources/updated' &&
          object(message.params).uri === previewUri
        )
          updated();
      },
      lost,
    ),
  );
  const local = stdio(
    device,
    [],
    (message) => {
      if (message.method === 'takeover') lost('stopped');
    },
    lost,
  );
  return { driver, local };
}

const errors = new Set([
  'target',
  'version',
  'refused',
  'protocol',
  'timeout',
  'image',
  'cancelled',
  'disconnected',
  'no_preview',
  'expired',
  'empty',
  'journal',
]);
export class Session {
  readonly key = randomUUID();
  readonly code = String(randomInt(100000, 1000000));
  phase: 'choosing' | 'watching' | 'paused' | 'stopped' | 'gap' = 'choosing';
  reason = '';
  private driver: Driver;
  private local: Peer;
  private target: Target | undefined;
  private dirty = false;
  private busy = false;
  private tickTimer?: NodeJS.Timeout;
  private expiry: NodeJS.Timeout;
  private renewed = 0;
  private reading: Promise<void> | undefined;
  private lastRead = 0;
  private lastPlayer = 0;
  private lastSeen = 0;
  private seq = 0;
  private frameAt = 0;
  private source = '';
  private image = '';
  private player: Awaited<ReturnType<typeof readPlayer>> | null = null;
  private proposal = '';
  private expiresAt = 0;
  private generation = 0;
  private gapAt = 0;
  private unavailableSince = 0;
  constructor(
    path: string,
    private broker: Broker,
    private test: boolean,
    factory = localPeers,
  ) {
    const peers = factory(
      path,
      () => {
        this.dirty = true;
      },
      (reason) => this.close(reason === 'stopped' ? '' : 'disconnected'),
    );
    this.driver = peers.driver;
    this.local = peers.local;
    this.expiry = setTimeout(() => this.close('expired'), 35000 + 120000);
  }
  get open() {
    return this.phase === 'choosing' || this.phase === 'watching';
  }
  private check() {
    if (!this.open || (this.expiresAt && Date.now() >= this.expiresAt)) throw Error('expired');
  }
  private fail(e: unknown) {
    this.close(e instanceof Error && errors.has(e.message) ? e.message : 'protocol');
  }
  async start(zh: boolean) {
    try {
      await this.driver.initialize();
      this.check();
      const rows = this.test ? [] : await this.driver.windows();
      if (!rows.length && !this.test) throw Error('empty');
      this.check();
      const selection = await this.local.request(
        'start',
        { windows: rows, code: this.code, test: this.test, zh },
        120000,
      );
      if (selection.cancelled) throw Error('cancelled');
      this.check();
      const window = positive(selection.window),
        pid = positive(selection.pid);
      const target = this.test
        ? { window, pid, name: 'Hi-Skydive' }
        : rows.find((row) => row.pid === pid && row.window === window);
      if (!target) throw Error('target');
      this.target = target;
      this.expiresAt = Date.now() + 35 * 60000;
      clearTimeout(this.expiry);
      this.expiry = setTimeout(() => this.close('expired'), 35 * 60000);
      await this.driver.select(target.pid);
      this.check();
      this.actor(await this.driver.observe(target));
      await this.driver.subscribe();
      this.check();
      this.phase = 'watching';
      this.dirty = true;
      this.tickTimer = setInterval(() => void this.tick(), 500);
      await this.tick();
    } catch (e) {
      this.fail(e);
    }
  }
  private actor(actor: Actor) {
    this.check();
    this.source = actor.source;
    this.image = actor.image;
    this.lastSeen = this.frameAt = this.renewed = Date.now();
    this.generation++;
  }
  // Resource notifications are latest-value hints, not a per-frame work queue.
  tick() {
    if (this.reading) return this.reading;
    this.reading = this.read().finally(() => {
      this.reading = undefined;
    });
    return this.reading;
  }
  private async read() {
    if (this.busy || this.phase !== 'watching' || !this.target) return;
    this.busy = true;
    try {
      this.check();
      const now = Date.now();
      if (now - this.renewed >= 240000 || now - this.lastSeen >= 10000) {
        const previous = this.source;
        this.actor(await this.driver.observe(this.target));
        if (previous !== this.source) this.seq = 0;
        this.dirty = true;
      }
      if (this.dirty || now - this.lastRead >= 4000) {
        this.dirty = false;
        this.lastRead = now;
        try {
          const p = await this.driver.preview(this.target);
          this.check();
          this.unavailableSince = 0;
          if (p.sequence < this.seq) throw Error('target');
          if (p.sequence > this.seq) {
            this.seq = p.sequence;
            if (p.age < 10000 && Date.now() - p.age >= this.frameAt) {
              this.frameAt = this.lastSeen = Date.now() - p.age;
              this.image = p.image;
              this.generation++;
            }
          }
        } catch (e) {
          if (!(e instanceof Error && e.message === 'no_preview')) throw e;
          this.unavailableSince ||= this.lastRead;
          if (now - this.unavailableSince >= 4500 || now - this.renewed >= 4500) throw e;
          this.dirty = true;
        }
      }
      if (this.test && now - this.lastPlayer >= 1000) {
        this.lastPlayer = now;
        const state = await readPlayer(this.local);
        this.check();
        if (!state.paused) this.proposal = '';
        else if (state.turn !== this.player?.turn || !this.proposal) this.proposal = randomUUID();
        this.player = state;
      }
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy = false;
    }
  }
  async play(proposal: unknown) {
    // Finish the current preview read, then recheck the pause token. Never queue behind a write.
    if (this.reading && !this.broker.busy) await this.reading;
    if (
      !this.test ||
      !this.target ||
      this.phase !== 'watching' ||
      !this.player?.paused ||
      !this.proposal ||
      proposal !== this.proposal ||
      this.busy
    )
      return;
    this.busy = true;
    this.proposal = '';
    const active = () => this.phase === 'watching' && Date.now() < this.expiresAt;
    try {
      await this.broker.run(
        {
          local: this.local,
          target: this.target,
          active,
          observe: async (target) => {
            const actor = await this.driver.observe(target, true).catch((error) => {
              this.fail(error);
              throw error;
            });
            this.actor(actor);
            return actor;
          },
          play: (target, actor) => this.driver.play(target, actor),
        },
        this.player.turn,
      );
      if (this.broker.latest?.result === 'unknown_outcome') this.close('unknown_outcome');
    } catch {
      this.close('journal');
    } finally {
      this.driver.discardView();
      this.busy = false;
    }
  }
  close(reason = '') {
    if (!this.open) return;
    this.phase =
      reason === 'paused' ? 'paused' : !reason || reason === 'cancelled' ? 'stopped' : 'gap';
    this.reason = reason;
    if (this.phase === 'gap') this.gapAt = Date.now();
    clearInterval(this.tickTimer);
    clearTimeout(this.expiry);
    this.image = '';
    this.proposal = '';
    this.player = null;
    this.target = undefined;
    this.local.close();
    this.driver.stop();
  }
  status(client: Fields) {
    if (this.open && this.expiresAt && Date.now() >= this.expiresAt) this.close('expired');
    const owner = client.key === this.key;
    const visible = owner && this.phase === 'watching';
    const age = this.frameAt ? Math.max(0, Date.now() - this.frameAt) : null;
    return {
      phase: this.open && !owner ? 'occupied' : this.phase,
      reason: this.reason,
      gapAt: this.gapAt,
      code: owner && this.phase === 'choosing' ? this.code : '',
      name: visible ? (this.target?.name ?? '') : '',
      source: this.source,
      age,
      lastSeen: this.lastSeen,
      generation: this.generation,
      image: visible && client.generation !== this.generation ? this.image : '',
      player: visible && this.test ? this.player : null,
      proposal:
        visible && this.player?.paused && this.broker.eligible(this.local, this.player.turn)
          ? this.proposal
          : '',
      expiresAt: this.expiresAt,
    };
  }
}

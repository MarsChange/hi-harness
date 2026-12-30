import type { Driver, Target } from './driver.js';
import { LivePreview } from './preview.js';
import type { Peer } from './stdio.js';
import { difference, recognize, sample, validate, type Rule } from './vision.js';

export type Member = {
  local: Peer;
  rule: Rule;
  current: () => boolean;
  finish: (reason: 'gap' | 'matched' | 'stopped' | 'expired' | 'paused', error?: unknown) => void;
  seen: (time: number) => void;
  generation?: number;
  baseline?: Awaited<ReturnType<typeof sample>>;
  scannedAt?: number;
  present?: boolean;
};

// Each member owns its local grant. The shared driver is never used for input.
export class Source {
  private members = new Set<Member>();
  private live: LivePreview;
  private stopped = false;
  private timer?: NodeJS.Timeout;
  private reading: Promise<void> | undefined;
  constructor(
    private driver: Driver,
    private target: Target,
  ) {
    this.live = new LivePreview(driver, target);
  }
  private async start() {
    await this.driver.select(this.target.pid);
    await this.live.start();
    if (this.stopped) return;
    this.timer = setInterval(() => void this.tick(), 500);
    this.timer.unref();
  }
  dirty() {
    this.live.dirty = true;
  }
  async join(member: Member) {
    const first = this.members.size === 0;
    this.members.add(member);
    if (first) await this.start();
    else {
      // Do not establish a new grant's baseline from a cached pre-grant frame.
      this.live.requireFresh();
      await this.reading;
    }
    if (member.current() && !member.baseline) await this.tick();
  }
  leave(member: Member) {
    this.members.delete(member);
    if (this.members.size) return false;
    this.stopped = true;
    clearInterval(this.timer);
    this.driver.stop();
    return true;
  }
  lost(error: unknown) {
    for (const member of this.members) member.finish('gap', error);
  }
  tick() {
    this.reading ??= this.read()
      .catch((e) => this.lost(e))
      .finally(() => {
        this.reading = undefined;
      });
    return this.reading;
  }
  private async read() {
    const members = [...this.members].filter((m) => m.current());
    await Promise.all(
      members.map(async (m) => {
        try {
          await validate(m.local, this.target);
        } catch (e) {
          m.finish('gap', e);
        }
      }),
    );
    if (!members.some((m) => m.current())) return;
    await this.live.read();
    const { image, generation, lastSeen } = this.live;
    let shot: ReturnType<Driver['detail']> | undefined;
    await Promise.all(
      members.map(async (m) => {
        if (!m.current()) return;
        try {
          m.seen(lastSeen);
          const now = Date.now();
          const text = !!m.rule.text;
          // Coalesce preview updates during OCR. A periodic detail read also
          // catches small text changes that downsampling hides.
          const elapsed = now - (m.scannedAt ?? 0);
          if (text && m.scannedAt !== undefined && elapsed < 1200) return;
          if (generation === m.generation && !(text && elapsed >= 12000)) return;
          const next = await sample(m.local, image, m.rule.region);
          if (!m.current() || generation !== this.live.generation) return;
          m.generation = generation;
          const old = m.baseline;
          const reset = !old || old.width !== next.width || old.height !== next.height;
          const delta = reset ? 0 : difference(old.data, next.data);
          if (!text) {
            if (reset) m.baseline = next;
            else if (delta >= 0.012) m.finish('matched');
            return;
          }
          if (!reset && !delta && elapsed < 12000) return;
          m.baseline = next;
          const detail = await (shot ??= this.driver.detail(this.target));
          if (!m.current()) return;
          const result = await recognize(m.local, detail, m.rule);
          if (!m.current()) return;
          m.scannedAt = Date.now();
          const found = result.lines.length > 0;
          if (!found && result.truncated) return;
          if (found && (m.present === false || (m.present === undefined && m.rule.includeCurrent)))
            m.finish('matched');
          m.present = found;
        } catch (e) {
          m.finish('gap', e);
        }
      }),
    );
  }
}

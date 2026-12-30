import type { Driver, Target, Actor } from './driver.js';

// One consumer per Live stream. Notifications coalesce while a read is in
// flight. Serializing formal refreshes with reads keeps one camera and lease.
export class LivePreview {
  dirty = true;
  private refresh = false;
  private lastRead = 0;
  private renewed = 0;
  private sequence = 0;
  private unavailableSince = 0;
  lastSeen = 0;
  source = '';
  image = '';
  generation = 0;

  constructor(
    private driver: Driver,
    private target: Target,
  ) {}

  accept(actor: Actor) {
    if (actor.source !== this.source) this.sequence = 0;
    this.source = actor.source;
    this.image = actor.image;
    this.lastSeen = this.renewed = Date.now();
    this.generation++;
  }

  async start() {
    this.accept(await this.driver.observe(this.target));
    await this.driver.subscribe();
  }

  requireFresh() {
    this.refresh = true;
  }

  async read() {
    const now = Date.now();
    if (this.refresh || now - this.renewed >= 240000 || now - this.lastSeen >= 10000) {
      this.refresh = false;
      this.accept(await this.driver.observe(this.target));
      this.dirty = true;
    }
    if (!this.dirty && now - this.lastRead < 4000) return;
    this.dirty = false;
    this.lastRead = now;
    try {
      const p = await this.driver.preview(this.target);
      this.unavailableSince = 0;
      if (p.sequence < this.sequence) throw Error('target');
      if (p.sequence > this.sequence) {
        this.sequence = p.sequence;
        const at = Date.now() - p.age;
        if (p.age < 10000 && at >= this.lastSeen) {
          this.lastSeen = at;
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
}

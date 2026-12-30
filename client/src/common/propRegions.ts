// A model is shared by every placement of its type. Only its nearest occupied
// cell matters for fetching. Keep the original meshes and their culling rules.
type Point = { x: number; z: number };
type Entry<T> = {
  item: T;
  cells: Set<number>;
  always: boolean;
  distance: number;
  started: boolean;
  primed?: boolean;
};

const NEAR_LIMIT = 8;
const WARM_LIMIT = 2;
const MARGIN = 16;

export class PropRegions<T> {
  private readonly remaining = new Map<T, Entry<T>>();
  private readonly near = new Set<T>();
  private readonly queue: Entry<T>[] = [];
  private readonly warm: Entry<T>[] = [];
  private dirty = false;
  private x = NaN;
  private z = NaN;
  private ring = -1;
  private running = 0;
  private readonly priming = new Set<Entry<T>>();

  private readonly side: number;
  private readonly columns: number;

  constructor(side: number, columns: number) {
    this.side = side;
    this.columns = columns;
  }

  add(item: T, cell: number, scale: number) {
    let job = this.remaining.get(item);
    if (!job) {
      job = { item, cells: new Set(), always: false, distance: Infinity, started: false };
      this.remaining.set(item, job);
    }
    // A monument may reach well outside its cell even before we know its mesh.
    if (!Number.isFinite(scale) || Math.abs(scale) > 2 || !Number.isFinite(cell)) job.always = true;
    else job.cells.add(cell);
    this.dirty = true;
  }

  get blocking() { return this.dirty || this.near.size > 0; }
  get active() { return this.running; }
  get waiting() { return this.remaining.size - this.running; }

  finish(item: T) {
    const job = this.remaining.get(item);
    if (!job) return;
    if (job.started) this.running--;
    this.near.delete(item);
    this.remaining.delete(item);
  }

  clear() {
    this.priming.clear();
    this.remaining.clear();
    this.near.clear();
    this.queue.length = this.warm.length = this.running = 0;
    this.dirty = false;
  }

  private rank(x: number, z: number, ring: number) {
    this.x = x;
    this.z = z;
    this.ring = ring;
    this.dirty = false;
    this.near.clear();
    this.queue.length = this.warm.length = 0;
    const inner = (ring + MARGIN) ** 2;
    const outer = (ring + MARGIN + this.side) ** 2;
    for (const job of this.remaining.values()) {
      let distance = job.always ? 0 : Infinity;
      for (const cell of job.cells) {
        const left = (cell % this.columns) * this.side;
        const top = Math.floor(cell / this.columns) * this.side;
        const dx = Math.max(left - x, 0, x - left - this.side);
        const dz = Math.max(top - z, 0, z - top - this.side);
        distance = Math.min(distance, dx * dx + dz * dz);
        if (distance === 0) break;
      }
      job.distance = distance;
      if (distance <= inner) {
        this.near.add(job.item);
        if (!job.started) this.queue.push(job);
      } else if (distance <= outer && !job.started && !job.primed && !this.priming.has(job)) this.warm.push(job);
    }
    // Stable ties keep the original type order.
    this.queue.sort((a, b) => a.distance - b.distance);
    this.warm.sort((a, b) => a.distance - b.distance);
  }

  // Called from the frame loop, after the warp has positioned the player.
  // Nothing continues asynchronously from a previously selected destination.
  pump(hero: Point | undefined, radius: number, allowWarm: boolean, start: (item: T) => void,
       prime?: (item: T) => Promise<boolean> | undefined) {
    if (!this.remaining.size) return;
    const positioned = hero && Number.isFinite(hero.x) && Number.isFinite(hero.z);
    const x = positioned && hero ? Math.floor(hero.x) : 0;
    const z = positioned && hero ? Math.floor(hero.z) : 0;
    const ring = positioned && radius >= 0 ? radius : Infinity;
    if (this.dirty || x !== this.x || z !== this.z || ring !== this.ring) this.rank(x, z, ring);
    const foreground = this.near.size > 0;
    if (!foreground && !allowWarm) return;
    const list = foreground ? this.queue : this.warm;
    const limit = foreground ? NEAR_LIMIT : WARM_LIMIT;
    while (list.length && this.running + (foreground ? 0 : this.priming.size) < limit) {
      const job = list.shift()!;
      // Anchor speculative reads to this job, never to its type alone. A
      // warp or a promotion can supersede them before the promise settles.
      if (!foreground && prime && job.primed === undefined) {
        const task = prime(job.item);
        if (task) {
          this.priming.add(job);
          const finish = (ready: boolean) => {
            this.priming.delete(job);
            if (job.started || this.remaining.get(job.item) !== job) return;
            job.primed = ready;
            // Re-rank on the next frame for the normal warm path, without
            // raising a scene hold or starting work from a stale callback.
            if (!ready) this.x = NaN;
          };
          task.then(finish, () => finish(false));
          continue;
        }
      }
      job.started = true;
      this.running++;
      start(job.item);
    }
  }
}

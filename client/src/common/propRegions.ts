// A model is shared by every placement of its type. The nearest occupied
// cell controls eligibility. Movement can only reorder background reads.
type Point = { x: number; z: number };
type Cell = { left: number; top: number; pass: number; distance: number; projected: number };
type Entry<T> = {
  item: T;
  cells?: Set<number>;
  near: boolean;
  distance: number;
  projected: number;
  started: boolean;
  primed?: boolean;
};

const NEAR_LIMIT = 8;
const WARM_LIMIT = 2;
const MARGIN = 16;
const HEADING_MS = 250;

function distanceSquared(cell: Cell, side: number, x: number, z: number) {
  const dx = Math.max(cell.left - x, 0, x - cell.left - side);
  const dz = Math.max(cell.top - z, 0, z - cell.top - side);
  return dx * dx + dz * dz;
}

export class PropRegions<T> {
  private readonly remaining = new Map<T, Entry<T>>();
  private grid: Cell[] = [];
  private pass = 0;
  private near = 0;
  private readonly queue: Entry<T>[] = [];
  private readonly warm: Entry<T>[] = [];
  private ordered?: Entry<T>[];
  private dirty = false;
  private rerank = false;
  private x = NaN;
  private z = NaN;
  private ring = -1;
  private lookX = 0;
  private lookZ = 0;
  private lastFrame = -Infinity;
  private expires = Infinity;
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
      job = { item, cells: new Set(), near: false, distance: Infinity, projected: Infinity, started: false };
      this.remaining.set(item, job);
    }
    // A monument may reach well outside its cell even before we know its mesh.
    if (!Number.isFinite(scale) || Math.abs(scale) > 2 || !Number.isFinite(cell)) job.cells = undefined;
    else job.cells?.add(cell);
    this.dirty = true;
  }

  get blocking() { return this.dirty || this.near > 0; }
  get active() { return this.running; }
  get waiting() { return this.remaining.size - this.running; }

  finish(item: T) {
    const job = this.remaining.get(item);
    if (!job) return;
    if (job.started) this.running--;
    else this.rerank = true;
    if (job.near) this.near--;
    this.remaining.delete(item);
    if (!this.remaining.size) this.clear();
  }

  clear() {
    this.priming.clear();
    this.remaining.clear();
    this.grid = [];
    this.rerank = false;
    this.near = 0;
    this.queue.length = this.warm.length = this.running = 0;
    this.dirty = false;
    this.lastFrame = -Infinity;
    this.expires = Infinity;
    this.x = this.z = NaN;
  }

  private rank(x: number, z: number, ring: number, now: number) {
    // Project half a cell along actual movement. Camera turns alone do not
    // move the target. Drop the hint on a warp, a long pause or a stop.
    if (x !== this.x || z !== this.z || ring !== this.ring || now >= this.expires) {
      const dx = x - this.x, dz = z - this.z;
      const step = Math.hypot(dx, dz);
      this.lookX = x;
      this.lookZ = z;
      this.expires = Infinity;
      if (step > 0 && step <= this.side / 2 && this.ring === ring && now - this.lastFrame < HEADING_MS) {
        this.lookX += this.side * dx / (2 * step);
        this.lookZ += this.side * dz / (2 * step);
        this.expires = now + HEADING_MS;
      }
    }
    this.x = x;
    this.z = z;
    this.ring = ring;
    this.dirty = false;
    this.rerank = false;
    this.near = 0;
    this.pass++;
    this.ordered = undefined;
    this.queue.length = this.warm.length = 0;
    const inner = (ring + MARGIN) ** 2;
    const outer = (ring + MARGIN + this.side) ** 2;
    for (const job of this.remaining.values()) {
      let distance = job.cells ? Infinity : 0;
      let projected = Infinity;
      // A cell shared by many model types has one distance per ranking.
      // Visit it lazily so sparse maps and the last few jobs stay cheap.
      if (job.cells) for (const index of job.cells) {
        const cell = this.grid[index] ??= {
          left: (index % this.columns) * this.side, top: Math.floor(index / this.columns) * this.side,
          pass: -1, distance: Infinity, projected: Infinity,
        };
        if (cell.pass !== this.pass) {
          cell.pass = this.pass;
          cell.distance = distanceSquared(cell, this.side, x, z);
          cell.projected = cell.distance > inner && cell.distance <= outer && this.expires !== Infinity
            ? distanceSquared(cell, this.side, this.lookX, this.lookZ) : Infinity;
        }
        distance = Math.min(distance, cell.distance);
        if (distance === 0) break;
        projected = Math.min(projected, cell.projected);
      }
      job.distance = distance;
      job.near = distance <= inner;
      if (job.near) {
        this.near++;
        if (!job.started) this.queue.push(job);
      } else if (distance <= outer && !job.started && !job.primed && !this.priming.has(job)) {
        job.projected = this.expires === Infinity ? distance : projected;
        this.warm.push(job);
      }
    }
  }

  // During a warp all eight slots can stay busy across many movement
  // updates. Only order the queue that is about to yield work.
  private order(list: Entry<T>[]) {
    this.ordered = list;
    list.sort((a, b) => a.distance - b.distance);
    // Promote only the best prediction. Keep the other warm slot for
    // the closest remaining model in case the player turns.
    if (list === this.warm && this.expires !== Infinity) {
      let best = 0;
      for (let i = 1; i < this.warm.length; i++)
        if (this.warm[i].projected < this.warm[best].projected) best = i;
      if (best) this.warm.unshift(this.warm.splice(best, 1)[0]);
    }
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
    const now = performance.now();
    if (this.dirty || this.rerank || x !== this.x || z !== this.z || ring !== this.ring || now >= this.expires)
      this.rank(x, z, ring, now);
    this.lastFrame = now;
    const foreground = this.near > 0;
    if (!foreground && !allowWarm) return;
    const list = foreground ? this.queue : this.warm;
    const limit = foreground ? NEAR_LIMIT : WARM_LIMIT;
    while (list.length && this.running + (foreground ? 0 : this.priming.size) < limit) {
      if (list !== this.ordered && list.length > 1) this.order(list);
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
            if (!ready) this.rerank = true;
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

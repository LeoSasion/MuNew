import type { Plane } from '../libs/babylon/exports';

/** Babylon edits the six planes in place. Compare the coefficients at full precision. */
export class FrustumSnapshot {
  private readonly last = new Float64Array(24);
  revision = 0;

  unchanged(planes: readonly Plane[]): boolean {
    if (planes.length !== 6) {
      this.revision++;
      this.last[0] = NaN;
      return false;
    }
    const a = this.last;
    let same = this.revision !== 0;
    for (let i = 0, j = 0; i < 6; i++, j += 4) {
      const { normal: n, d } = planes[i];
      if (a[j] === n.x && a[j + 1] === n.y && a[j + 2] === n.z && a[j + 3] === d) continue;
      a[j] = n.x;
      a[j + 1] = n.y;
      a[j + 2] = n.z;
      a[j + 3] = d;
      same = false;
    }
    if (!same) this.revision++;
    return same;
  }
}

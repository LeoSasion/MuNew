import type { Entity } from '../world';

type Target = Required<Pick<Entity, 'modelObject' | 'transform'>> & Pick<Entity, 'charAppearance'>;
type Point = { x: number; y: number; z: number };
type Ray = { origin: Point; direction: Point };
type Sample = {
  id: number; action: number; outfit?: number; scale: number;
  x: number; y: number; z: number; radiusSq: number; expires: number;
};

/**
 * Broad phase for passive hover only. The exact box still decides hits and
 * ordering. Discard the estimate on a rig/gear/action change or large step.
 * An animated silhouette can grow between samples, so leave room for motion
 * and bypass the entire cache for an actual click or drag.
 */
export class HoverBounds {
  private readonly samples = new WeakMap<object, Sample>();
  private phase = 0;

  skip(e: Target, ray: Ray, now: number): boolean {
    const model = e.modelObject;
    const row = this.samples.get(model);
    if (!row || now >= row.expires || row.scale !== e.transform.scale ||
        row.id !== model.gltf?.mesh.uniqueId || row.action !== model.CurrentAction ||
        e.charAppearance?.changed || row.outfit !== e.charAppearance?.applied) return false;

    const { x, y, z } = e.transform.pos;
    if ((x - row.x) ** 2 + (y - row.y) ** 2 + (z - row.z) ** 2 > 1) return false;

    // Distance to the closest point on the ray. Don't assume unit direction.
    const v = ray.direction;
    const lengthSq = v.x * v.x + v.y * v.y + v.z * v.z;
    if (!(lengthSq > 0)) return false;
    const dx = x - ray.origin.x, dy = y - ray.origin.y, dz = z - ray.origin.z;
    const t = Math.max(0, (dx * v.x + dy * v.y + dz * v.z) / lengthSq);
    return (dx - v.x * t) ** 2 + (dy - v.y * t) ** 2 + (dz - v.z * t) ** 2 > row.radiusSq;
  }

  measure(e: Target, min: Point, max: Point, now: number): void {
    const model = e.modelObject;
    const id = model.gltf?.mesh.uniqueId;
    if (id === undefined || e.charAppearance?.changed) {
      this.samples.delete(model);
      return;
    }
    const { x, y, z } = e.transform.pos;
    const dx = Math.max(Math.abs(x - min.x), Math.abs(x - max.x));
    const dy = Math.max(Math.abs(y - min.y), Math.abs(y - max.y));
    const dz = Math.max(Math.abs(z - min.z), Math.abs(z - max.z));
    const radiusSq = 2.25 * (dx * dx + dy * dy + dz * dz) + 1;

    let row = this.samples.get(model);
    const action = model.CurrentAction, outfit = e.charAppearance?.applied, scale = e.transform.scale;
    // Stagger the next refresh across four hover samples in a crowd.
    const expires = now + 250 + 50 * (this.phase++ & 3);
    if (!row) {
      row = { id, action, outfit, scale, x, y, z, radiusSq, expires };
      this.samples.set(model, row);
      return;
    }
    row.id = id;
    row.action = action;
    row.outfit = outfit;
    row.scale = scale;
    row.x = x;
    row.y = y;
    row.z = z;
    row.radiusSq = radiusSq;
    row.expires = expires;
  }
}

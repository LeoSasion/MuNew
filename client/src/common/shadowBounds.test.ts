import { describe, expect, it } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Mesh, Plane, Scene, TransformNode, Vector3, VertexBuffer } from '../libs/babylon/exports';
import { boxInView, installShadowBounds, shadowReach } from './shadowBounds';

describe('projected shadow visibility', () => {
  it('retains the sun projection over varying slopes, offsets and dilation directions', () => {
    const origin = new Vector3(138, 3, 144);
    let seed = 511;
    const next = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 2 ** 32);
    let rejected = 0;
    for (let i = 0; i < 5000; i++) {
      const lo = new Vector3(130 + 8 * next(), 4 * next(), 140 + 8 * next());
      const hi = lo.add(new Vector3(6 * next(), 9 * next(), 4 * next()));
      const reach = shadowReach(lo, hi, origin, 20, 40, 0.03);
      const axis = Math.PI * 2 * next(), normal = Math.PI * 2 * next();
      const x = next() * (hi.x - lo.x) + lo.x + 0.03 * Math.cos(normal);
      const z = next() * (hi.z - lo.z) + lo.z + 0.03 * Math.sin(normal);
      const y = next() * (hi.y - lo.y) + lo.y - origin.y;
      const a = (x - origin.x) * Math.cos(axis) + (z - origin.z) * Math.sin(axis);
      const fold = y * (a + 20) / Math.min(y - 40, -0.001);
      const p = new Vector3(x + fold * Math.cos(axis), 0.07 + next() * 3.825, z + fold * Math.sin(axis));
      const n = new Vector3(next() - 0.5, next() - 0.5, next() - 0.5).normalize();
      const plane = new Plane(n.x, n.y, n.z, -Vector3.Dot(p, n) + next() * 30 - 15);
      if (boxInView([plane], lo.x - reach, 0.07, lo.z - reach,
          hi.x + reach, 3.895, hi.z + reach)) continue;
      if (plane.dotCoordinate(p) >= 0) throw new Error('dropped visible vertex ' + i);
      rejected++;
    }
    expect(rejected).toBeGreaterThan(500);
    expect(shadowReach(origin, new Vector3(138, 44, 144), origin, 20, 40, 0.03)).toBe(Infinity);
  });

  it('waits for a static pose, follows a moving parent and releases culling on play', () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    try {
      const root = new TransformNode('root', scene);
      const part = new Mesh('wall', scene);
      part.setVerticesData(VertexBuffer.PositionKind, [0,0,0, 1,0,0, 0,3,0]);
      part.setIndices([0, 1, 2]);
      part.metadata = {};
      const clone = part.clone('shadow', root);
      clone.metadata = { shadowOriginNode: root };
      clone.doNotSyncBoundingInfo = clone.alwaysSelectAsActiveMesh = true;
      installShadowBounds(clone, 20, 40, 0.03, 0.07, 3.825);
      const visible = () => {
        clone.computeWorldMatrix(true);
        return clone.isInFrustum([new Plane(1, 0, 0, -10)]);
      };
      expect(visible()).toBe(true);
      part.metadata.staticCaster = true;
      expect(visible()).toBe(false);
      root.position.x = 8; // The wall ends at x=9. Its projection can enter the view.
      expect(visible()).toBe(true);
      root.position.x = -15;
      expect(visible()).toBe(false);
      part.metadata.staticCaster = false;
      expect(visible()).toBe(true);
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});

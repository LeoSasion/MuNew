import { expect, it, vi } from 'vitest';
import { World as Entities } from 'miniplex';
import { Vector3 } from '../../libs/babylon/exports';
import type { Entity, World } from '../world';
import { BoidSystem } from './boidSystem';

vi.mock('../../common/boids', () => {
  const spec = { kind: 'fish', turn: 15 };
  return {
    boidsFor: () => spec, FADE_IN: 1.1, FADE_OUT: .7, MAX_BOIDS: 13, SPAWN_INTERVAL: .55,
    MU_UNIT: .01, TICKS_PER_SECOND: 25,
  };
});
vi.mock('../../common/gameOptions', () => ({ GameOptions: { ambientParticles: true } }));
vi.mock('../../effects', () => ({}));
vi.mock('../../effects/recipes', () => ({}));
vi.mock('../../events/invasion', () => ({ invasionEvent: () => false }));
vi.mock('../../libs/sfx', () => ({}));

function flock() {
  const world = Object.assign(new Entities<Entity>(), {
    playerEntity: { transform: { pos: Vector3.Zero() } },
    getTerrainFlag: () => 0,
  }) as unknown as World;
  const update = BoidSystem(world).update!;
  update(0);
  const add = (x: number, leaving = false) => world.add({
    transform: { pos: new Vector3(x, 2, 0), rot: Vector3.Zero(), scale: 1 },
    boid: {
      kind: 'fish', ai: 'fly', life: 10, yaw: 0, rise: 0, velocity: 0, timer: 0,
      leadX: x, leadZ: 0, alpha: leaving ? .01 : 1, leaving,
    },
  });
  return { add, update, members: world.with('boid', 'transform') };
}

it('excludes a neighbour exactly on the flock radius but steers just inside', () => {
  const { add, update } = flock();
  const first = add(0);
  const near = add(4);
  update(.04);
  expect(first.boid!.yaw).toBe(0);
  near.transform!.pos.x = 3.999;
  update(.04);
  expect(first.boid!.yaw).toBe(15);
});

it('processes each survivor once and stops steering toward a fading member immediately', () => {
  const { add, update, members } = flock();
  const first = add(0);
  add(2, true);
  add(6);
  update(.04);
  expect(members.size).toBe(2);
  expect(first.boid!.yaw).toBe(0);
  expect(members.entities.map(e => e.boid.life)).toEqual([9.96, 9.96]);
});

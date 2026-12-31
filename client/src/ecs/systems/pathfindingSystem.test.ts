import { expect, it, vi } from 'vitest';
import { TERRAIN_SIZE } from '../../common/terrain/consts';
import { createPathfinding } from '../../libs/pathfinding';
import type { World } from '../world';
import { PathfindingSystem } from './pathfindingSystem';

vi.mock('../../consts', () => ({ DEBUG_PATHFINDING: true }));
vi.mock('../worldEvents', () => ({
  onWorldEvent: (_: World, event: string, handler: () => void) => {
    if (event === 'warpCompleted') warp = handler;
  },
}));
vi.mock('../../libs/babylon/exports', () => ({
  CreateBox: () => ({
    position: { set() {} }, dispose() {}, thinInstanceBufferUpdated() {},
    thinInstanceAdd: (point: number[]) => cells.push(point),
  }),
  Matrix: { Translation: (x: number, y: number, z: number) => [x, y, z] },
  StandardMaterial: class {},
}));

let warp: () => void;
const cells: number[][] = [];

it('rebuilds walls on warp without expanding the grid for debug drawing', () => {
  const pathfinder = createPathfinding({ width: TERRAIN_SIZE, height: TERRAIN_SIZE });
  const live = pathfinder.getNode(7, 13)!;
  const lookup = vi.spyOn(pathfinder.graph, 'getNode');
  let wall = 7;
  const world = {
    with: () => [], terrain: {}, pathfinder,
    playerEntity: { transform: { pos: { y: 0 } } },
    isWalkable: (x: number, y: number) => x !== wall || y !== 13,
  };
  const update = PathfindingSystem(world as unknown as World).update!;
  update(0);
  expect(live.weight).toBe(0);
  wall = TERRAIN_SIZE - 1;
  update(0);
  expect(live.weight).toBe(0);
  warp();
  update(0);
  expect(live.weight).toBe(1);
  expect(pathfinder.graph.getWeight(wall, 13)).toBe(0);
  expect(cells).toEqual([[7, 0, 13], [wall, 0, 13]]);
  expect(lookup).not.toHaveBeenCalled();
});

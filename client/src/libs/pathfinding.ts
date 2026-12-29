import type { IVector2Like } from './babylon/exports';
import { Graph, type GridNode, astar } from './astar';

type MapInfo = {
  width: number;
  height: number;
};

export type Pathfinding<TValue> = {
  graph: Graph;
  mapInfo: MapInfo;
  posToIndex: (pos: IVector2Like) => [number, number];
  indexToPos: (ind: [number, number]) => IVector2Like;
  search: (
    from: IVector2Like,
    to: IVector2Like,
    options?: Parameters<(typeof astar)['search']>[3]
  ) => IVector2Like[];
  findNode: (point: IVector2Like) => GridNode<TValue> | undefined;
  getNode: (i: number, j: number) => GridNode<TValue> | undefined;
  parseString: (str: string) => void;
  generateString: () => string;
  idToIndex: (id: number, ref?: [number, number]) => [number, number];
  indexToId: (i: number, j: number) => number;
  applyOpenedPatch: (ids: number[]) => void;
  applyClosedPatch: (ids: number[]) => void;
  clear: () => void;
};

export function createPathfinding<TValue = number>(
  mapInfo: MapInfo
): Pathfinding<TValue> {
  // Equal columns share one internal snapshot until first use.
  const open = new Array<number>(mapInfo.height).fill(1);
  const graph = new Graph(new Array(mapInfo.width).fill(open), { diagonal: true });

  /**
   * Tile under a world point. Clamped to the map: a click that lands past
   * the edge (the camera sees beyond tile 255) becomes a walk to the edge
   * tile instead of an out-of-range read that threw.
   */
  function tile(value: number, size: number) {
    return Math.min(Math.max(Math.floor(value + 0.5), 0), size - 1);
  }

  function posToIndex({ x, y }: IVector2Like): [number, number] {
    return [tile(x, mapInfo.width), tile(y, mapInfo.height)];
  }

  const nodeAt = ({ x, y }: IVector2Like) =>
    graph.getNode(tile(x, mapInfo.width), tile(y, mapInfo.height));

  function indexToV3(ind: [number, number]): IVector2Like {
    return { x: ind[0], y: ind[1] };
  }

  const getNode = (x: number, y: number) =>
    graph.getNode(x, y) as GridNode<TValue> | undefined;

  function patch(ids: number[], weight: number) {
    if (!Array.isArray(ids)) return;
    for (const id of ids) {
      graph.setWeight(Math.floor(id / mapInfo.height), id % mapInfo.height, weight);
    }
  }

  function indexToId(i: number, j: number): number {
    return i * mapInfo.height + j;
  }

  return {
    mapInfo,
    graph,
    posToIndex,
    indexToPos: indexToV3,
    search: (from, to, options) => {
      const start = nodeAt(from)!;
      const finish = nodeAt(to)!;
      // `closest`: a click on (or walled off from) an unwalkable tile still
      // walks the hero as far toward it as the map allows, the way the
      // original's `PathFinding2` does, instead of ignoring the click.
      const goal = astar.searchEnd(graph, start, finish, { closest: true, ...options });
      // Project the parent chain directly into the caller-owned path, including
      // the origin even when the exact destination could not be reached.
      const path: IVector2Like[] = [];
      for (let node: GridNode | null = goal ?? start; node; node = node.parent) {
        path.push({ x: node.x, y: node.y });
      }
      return path.reverse();
    },
    getNode,
    findNode: point => nodeAt(point) as GridNode<TValue> | undefined,
    generateString: () => {
      let s = '';
      for (let x = 0; x < mapInfo.width; x++) {
        for (let y = 0; y < mapInfo.height; y++) s += graph.getWeight(x, y);
      }
      return s;
    },
    parseString: str => {
      for (let x = 0; x < mapInfo.width; x++) {
        for (let y = 0; y < mapInfo.height; y++) {
          graph.setWeight(x, y, str[indexToId(x, y)] === '0' ? 0 : 1);
        }
      }
    },
    idToIndex: (id, ref) => {
      const x = Math.floor(id / mapInfo.height);
      const z = id % mapInfo.height;
      if (ref !== undefined) {
        ref[0] = x;
        ref[1] = z;
        return ref;
      }
      return [x, z];
    },
    indexToId,
    applyOpenedPatch: ids => patch(ids, 1),
    applyClosedPatch: ids => patch(ids, 0),
    clear: () => graph.resetOpen(),
  };
}

// Optional build hints. The parsed map, never the catalog, decides whether
// a slot can be skipped. All reachable pixels are ready before warp commit.
export type LayerPlan = { order: string[]; aliases: number[] };
type Point = { x: number; y: number };
type Mapping = { layer1: Uint8Array; layer2: Uint8Array };
type Read = (name: string, files: ReadonlySet<string>, signal?: AbortSignal) => Promise<Uint8Array>;

export function layerPlan(names: string[], data: unknown, pos?: Point): LayerPlan | undefined {
  if (!Array.isArray(data)) return;
  const [cells, substitutes] = data;
  const tiles = names.slice(5);
  if (!tiles.length || tiles.length > 16 || !Array.isArray(cells) || cells.length !== 16 ||
      !substitutes || typeof substitutes !== 'object' || Array.isArray(substitutes)) return;
  const files = tiles.map(path => path.slice(path.lastIndexOf('/') + 1));
  const aliases = files.map((file, i) =>
    Object.prototype.hasOwnProperty.call(substitutes, file) ? files.indexOf(substitutes[file]) : i);
  let near = 0, all = 0;
  for (let i = 0; i < cells.length; i++) {
    const bits = cells[i];
    if (!Number.isInteger(bits) || bits < 0 || bits >= (1 << tiles.length)) return;
    all |= bits;
    // Prioritise every 64x64 region intersecting the landing area.
    if (pos && Math.abs((i % 4) * 64 + 32 - pos.x) <= 64 &&
        Math.abs((i >> 2) * 64 + 32 - pos.y) <= 64) near |= bits;
  }
  if (!all) return;
  const first: string[] = [], rest: string[] = [];
  for (const [i, id] of aliases.entries()) {
    if (!Number.isInteger(id) || id < 0 || id >= tiles.length || aliases[id] !== id) return;
    if (id === i) (near & (1 << i) ? first : rest).push(tiles[i]);
    else if (all & (1 << i)) return;
  }
  return { order: [...new Set([...first, ...rest])], aliases };
}

function covers({ layer1, layer2 }: Mapping, aliases: number[]) {
  if (layer1?.length !== 65536 || layer2?.length !== 65536) return false;
  const skipped = new Uint8Array(256);
  for (const [i, id] of aliases.entries()) if (id !== i) skipped[i] = 1;
  for (let i = 0; i < layer1.length; i++) if (skipped[layer1[i]] || skipped[layer2[i]]) return false;
  return true;
}

// Start every core read synchronously so a map takes ownership of all
// speculative requests before another warp can take their place.
export function startTerrainInputs<T extends Mapping>(
  names: string[], read: Read,
  parse: (height: Uint8Array, att: Uint8Array, map: Uint8Array, objects: Uint8Array) => Promise<T>,
  hint?: Promise<LayerPlan | undefined>, signal?: AbortSignal
) {
  const files = new Set(names);
  const reads = new Map<string, Promise<Uint8Array>>();
  const take = (name: string) => {
    let bytes = reads.get(name);
    if (!bytes) {
      try {
        signal?.throwIfAborted();
        bytes = read(name, files, signal);
      }
      catch (error) { bytes = Promise.reject(error); }
      reads.set(name, bytes);
    }
    return bytes;
  };
  const tiles = names.slice(5);
  const [att, height, map, light, objects] = names.slice(0, 5).map(take);
  const bulk = Promise.all([height, att, map, objects]).then(values => {
    // A newer warp may now own the pending bytes. Never transfer them twice.
    signal?.throwIfAborted();
    return parse(...values);
  });
  const core = Promise.all([bulk, light]).then(([bulk, terrainLightBytes]) => ({ bulk, terrainLightBytes }));
  const start = async (plan?: LayerPlan) => {
    signal?.throwIfAborted();
    if (!plan) return Promise.all(tiles.map(take));
    // Subscribe once per distinct URL, in priority order. If a stale hint
    // skipped an original, start it as soon as the mapping is available.
    const { order, aliases } = plan;
    const initial = Promise.all(order.map(take));
    const fallback = aliases.some((id, i) => id !== i)
      ? bulk.then(map => covers(map, aliases) ? undefined : Promise.all(tiles.map(take)))
      : undefined;
    const [bytes, originals] = await Promise.all([initial, fallback]);
    // layerPlan guarantees all representatives occur in order (at most 16).
    return originals ?? aliases.map(id => bytes[order.indexOf(tiles[id])]);
  };
  return { core, tiles: hint ? hint.then(start, () => start()) : start() };
}

// The offline audit checks the complete set without creating GPU resources.
export async function readTerrainInputs<T extends Mapping>(...args: Parameters<typeof startTerrainInputs<T>>) {
  const { core, tiles } = startTerrainInputs(...args);
  const [result, tileBytes] = await Promise.all([core, tiles]);
  return { ...result, tileBytes };
}

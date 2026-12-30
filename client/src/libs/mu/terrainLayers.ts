// Optional build hints. The parsed map, never the catalog, decides whether
// a slot can be skipped. All reachable pixels are ready before warp commit.
export type LayerPlan = { order: string[]; aliases: number[] };
type Point = { x: number; y: number };
type Mapping = { layer1: Uint8Array; layer2: Uint8Array };
type Read = (name: string, files: ReadonlySet<string>) => Promise<Uint8Array>;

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
  if (aliases.every((id, i) => i === id)) return true;
  if (layer1?.length !== 65536 || layer2?.length !== 65536) return false;
  const skipped = new Uint8Array(256);
  for (const [i, id] of aliases.entries()) if (id !== i) skipped[i] = 1;
  for (let i = 0; i < layer1.length; i++) if (skipped[layer1[i]] || skipped[layer2[i]]) return false;
  return true;
}

export async function readTerrainInputs<T extends Mapping>(
  names: string[], read: Read,
  parse: (height: Uint8Array, att: Uint8Array, map: Uint8Array, objects: Uint8Array) => Promise<T>,
  hint?: Promise<LayerPlan | undefined>
) {
  const files = new Set(names);
  const reads = new Map<string, Promise<Uint8Array>>();
  const take = (name: string) => {
    let bytes = reads.get(name);
    if (!bytes) {
      bytes = read(name, files);
      reads.set(name, bytes);
    }
    return bytes;
  };
  const tiles = names.slice(5);
  const core = Promise.all(names.slice(0, 5).map(take)).then(async ([att, height, map, light, objects]) =>
    ({ bulk: await parse(height, att, map, objects), terrainLightBytes: light }));
  const start = async (plan?: LayerPlan) => {
    await Promise.all((plan?.order ?? tiles).map(take));
    return plan;
  };
  // Metadata, parsing and images overlap. Observe both failures immediately.
  const [result, plan] = await Promise.all([core, hint ? hint.then(start, () => start()) : start()]);
  const aliases = plan && covers(result.bulk, plan.aliases) ? plan.aliases : undefined;
  // Old or mismatched catalog: read every missing original before committing.
  const tileBytes = await Promise.all(tiles.map((_, i) => take(tiles[aliases?.[i] ?? i])));
  return { ...result, tileBytes };
}

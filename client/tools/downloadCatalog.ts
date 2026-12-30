// Build-time only. Attach verified local alternatives to the original row.
// A missing, stale or unsupported optional cache leaves that row alone.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { bodySize, imageSize, restoreModel, valid } from '../src/common/modelRecipe.ts';
import { dirname, join } from 'node:path';
import type { AssetGroup, AssetsIndex, Variant } from '../src/common/downloadPlan';
import { BLOCK, DIGEST, MAX_UPDATES, blockCount } from '../src/common/assetUpdates.ts';
import { modelPath } from '../src/common/modelPath.ts';

// Only the final production index knows which worlds have all four gzip
// inputs. Put that small hint in the entry page, avoiding a manifest fetch.
export function markTerrainGzip(root: string, groups: AssetGroup[]) {
  const path = join(root, 'index.html');
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return;
  const worlds: number[] = [];
  for (const group of groups) {
    const n = group.world;
    if (group.kind !== 'map' || !n || !Number.isSafeInteger(n) || n < 1 || n > 9999) continue;
    const rows = group.dirs.find(([dir]) => dir === './game-assets/World' + n + '/')?.[1];
    const base = 'EncTerrain' + n;
    if (rows && [base + '.att', base + '.map', base + '.obj', 'TerrainHeight.OZB']
      .every(file => rows.some(([name, , gz]) => name === file && gz))) worlds.push(n);
  }
  const old = readFileSync(path, 'utf8');
  const cleaned = old.replace(/<meta name="munew-terrain-gzip" content="[0-9 ]*">/g, '');
  const tag = '<meta name="munew-terrain-gzip" content="' + worlds.join(' ') + '">';
  const html = worlds.length ? cleaned.replace('</head>', tag + '</head>') : cleaned;
  if (html !== old) {
    writeFileSync(path + '.munew-tmp', html, { flag: 'wx' });
    renameSync(path + '.munew-tmp', path);
  }
}

export const languages = new Map(Object.entries({
  Bul: 'Български', Chi: '中文', Fre: 'Français', Ger: 'Deutsch', Ita: 'Italiano',
  Jpn: '日本語', Kor: '한국어', Pol: 'Polski', Por: 'Português', Rom: 'Română',
  Rus: 'Русский', Spn: 'Español', Tha: 'ไทย', Vie: 'Tiếng Việt',
}));

const player = 'game-assets/Player/';
const rig = player + 'player-v1.rig';
const slots = ['Helm', 'Armor', 'Pant', 'Glove', 'Boot'];

export function downloadCatalog(root: string) {
  const variants: Variant[] = [];
  const ids = new Map<string, number>();
  const indexes = new Map<string, Record<string, unknown> | null>();

  function read(name: string) {
    if (!indexes.has(name)) {
      try {
        const file = join(root, name);
        if (!existsSync(file) || statSync(file).size > 16 * 1024 * 1024) {
          indexes.set(name, null);
          return;
        }
        let value = JSON.parse(readFileSync(file, 'utf8'));
        if (name.startsWith('munew-models/') && typeof value?.gzip === 'string') {
          if (!Number.isSafeInteger(value.size) || value.size < 1 ||
              value.size > 1024 * 1024 || value.gzip.length > value.size) throw Error('Invalid catalog');
          const raw = gunzipSync(Buffer.from(atob(value.gzip), 'binary'), { maxOutputLength: value.size });
          if (raw.length !== value.size) throw Error('Invalid catalog length');
          value = JSON.parse(raw.toString('utf8'));
        }
        indexes.set(name, value && typeof value === 'object' ? value : null);
      } catch {
        indexes.set(name, null);
      }
    }
    return indexes.get(name);
  }

  function record(path: string, catalog?: string): number | undefined {
    const url = './' + path;
    // A terrain pack can belong to two maps. Keep both catalog dependencies
    // and let the page coalesce the actual binary request by URL.
    const identity = url + ':' + (catalog ?? '');
    if (ids.has(identity)) return ids.get(identity);
    const file = join(root, path);
    if (!existsSync(file) || !statSync(file).isFile()) return;
    const size = statSync(file).size;
    if (!size) return;
    const row: Variant = [url, size];
    const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
    if (catalog) {
      const key = path.split('/').pop()!.split('.')[0];
      if (!hash.startsWith(key)) return;
      const index = record(catalog);
      if (index === undefined) return;
      row.push(index);
    } else if (!/^munew-models\/[a-f0-9]{32}\.(bin|img)$/.test(path)) {
      // Mutable catalog / rig names need a fingerprint for repeat downloads.
      row.push(null, hash.slice(0, 32));
    }
    ids.set(identity, variants.length);
    return variants.push(row) - 1;
  }

  // Each GLB needs a folder catalog, a body and zero or more external
  // images. Check the complete reconstruction before offering any of them.
  // A stale cache must never displace a working original in the downloader.
  function model(path: string, folder: string, name: string) {
    const catalog = 'munew-models/' + folder + '.json';
    const entry = read(catalog)?.[name];
    if (!valid(entry)) return;
    try {
      const [sha, body, size, parts] = entry;
      if (statSync(join(root, path)).size !== size) return;
      const files = new Map<string, Buffer>();
      function readChunk(key: string, ext: string, length?: number) {
        const file = 'munew-models/' + key + ext;
        const hit = files.get(file);
        if (hit) return hit;
        const actual = statSync(join(root, file)).size;
        if (actual > 16 * 1024 * 1024 || (length !== undefined && length !== actual))
          throw Error('Wrong chunk length');
        const bytes = readFileSync(join(root, file));
        if (!createHash('sha256').update(bytes).digest('hex').startsWith(key)) throw Error('Stale chunk');
        files.set(file, bytes);
        return bytes;
      }
      const source = gunzipSync(readChunk(typeof body === 'string' ? body : body[0], '.bin'),
        { maxOutputLength: bodySize(body, size) });
      const tiles = parts.map(part => typeof part[2] === 'string' ? readChunk(part[2], '.img', imageSize(part)) : undefined);
      const raw = restoreModel(entry, source, tiles);
      if (!raw || createHash('sha256').update(raw).digest('hex') !== sha ||
          !readFileSync(join(root, path)).equals(raw)) return;
      const result: number[] = [];
      for (const file of [catalog, ...files.keys()]) {
        const id = record(file);
        if (id === undefined) return;
        result.push(id);
      }
      const v4 = parts.some(part => part.length === 5) || (typeof body !== 'string' && body[2] === 'pred');
      const version = entry.length === 5 ? 5 : v4 ? 4 : typeof body === 'string' ? 1 :
        body[2] === 'xyz' || body.length === 4 ? 3 : body.length === 2 ? 2 : 1;
      return { ids: result, version };
    } catch {
      return; // Optional cache not present, unreadable or invalid.
    }
  }

  const hasRig = existsSync(join(root, player + 'player.glb')) && existsSync(join(root, rig));
  function replacement(path: string): number | undefined {
    if (hasRig && path === player + 'player.glb') return record(rig);
    if (/^Data\/(?:Interface\/.*|World\d+\/mini_map)\.ozt$/i.test(path)) {
      const catalog = 'munew-sprites/index.json';
      const file = read(catalog)?.[path.slice(5).toLowerCase()];
      if (typeof file === 'string' && /^[a-f0-9]{24}\.(png|webp)$/.test(file))
        return record('munew-sprites/' + file, catalog);
    }
    const tile = /^game-assets\/(World\d+)\/((?:Tile\w+|TerrainLight)\.OZJ)$/.exec(path);
    if (tile) {
      const catalog = 'munew-terrain/' + tile[1] + '.json';
      const index = read(catalog);
      const files = index?.files as Record<string, unknown> | undefined;
      // A slot unused by the entire map shares its same-size representative's
      // pack. If that pack fails, the downloader still owns both originals.
      const alias = Array.isArray(index?.layers) && index.layers[1]?.[tile[2]];
      const item = files?.[tile[2]] ?? (typeof alias === 'string' && /^Tile\w+\.OZJ$/.test(alias)
        ? files?.[alias] : undefined);
      if (Array.isArray(item) && typeof item[0] === 'string' && /^[a-f0-9]{32}$/.test(item[0]))
        return record('munew-terrain/' + item[0] + '.bin', catalog);
    }
    const part = /^game-assets\/Player\/((?:CW_|HDK_)?)(Helm|Armor|Pant|Glove|Boot)(Class|Male|ElfC?|Monk)([0-9]{2,3})\.glb$/.exec(path);
    if (part) {
      const catalog = 'munew-gear/' + part[1] + part[3] + '.json';
      const sets = read(catalog);
      const item = sets?.[part[4] + '/' + part[2]] ?? sets?.[part[4]];
      if (Array.isArray(item) && typeof item[0] === 'string' && /^[a-f0-9]{32}$/.test(item[0]) &&
          Array.isArray(item[3]) && item[3][slots.indexOf(part[2])] > 0)
        return record('munew-gear/' + item[0] + '.bin', catalog);
    }
  }
  // Keep the shared-model graph out of the default index. Its row
  // positions are stable only after all ordinary groups have been sorted.
  function modelList(out: string, groups: AssetGroup[]): AssetsIndex['modelList'] {
    if (!existsSync(join(root, 'munew-models'))) return;
    const first = variants.length;
    const links: number[][] = [];
    let version = 1;
    for (const [g, group] of groups.entries()) {
      if (!['core', 'monsters', 'map'].includes(group.kind)) continue;
      for (const [d, [dir, rows]] of group.dirs.entries()) {
        for (const [r, [name]] of rows.entries()) {
          const path = dir + name;
          const location = modelPath(path);
          if (!location || name.includes('/')) continue;
          const entry = model(path.slice(2), location.folder, location.name);
          if (!entry) continue;
          version = Math.max(version, entry.version);
          links.push([g, d, r, ...entry.ids]);
        }
      }
    }
    const extra = variants.splice(first);
    for (const [name, id] of ids) if (id >= first) ids.delete(name);
    if (!links.length) return;
    // Older clients require a numeric first field. They will keep the GLBs
    // instead of preloading a body they cannot decode offline.
    const graph = version === 1 ? [first, extra, links] : ['models-v' + version, first, extra, links];
    const raw = Buffer.from(JSON.stringify(graph));
    if (raw.length > 16 * 1024 * 1024) throw Error('Model index too large');
    const packed = gzipSync(raw, { level: 9 });
    const hash = createHash('sha256').update(packed).digest('hex');
    const file = join(dirname(out), 'models-index-' + hash + '.bin');
    if (!existsSync(file) || !readFileSync(file).equals(packed)) writeFileSync(file, packed);
    return [hash, packed.length, raw.length];
  }

  return { variants, replacement, modelList, skip: (path: string) => hasRig && path === rig };
}

// Both versions use exactly the same item icon URLs. Keep the count and
// transfer size in the picker; only an explicit selection needs the rows.
export function detachIcons(out: string, icons: AssetGroup) {
  const rows = JSON.stringify(icons.dirs);
  const key = createHash('sha256').update(rows).digest('hex').slice(0, 32);
  const file = join(dirname(out), 'items-index-' + key + '.json');
  if (!existsSync(file) || readFileSync(file, 'utf8') !== rows) writeFileSync(file, rows);
  icons.iconList = [key, Buffer.byteLength(rows)];
  icons.dirs = [];
}

// The picker only needs the size and name of a group's revision list. Keep
// the binary data separate so e.g. 8,000 icon hashes cost nothing until used.
export function attachUpdates(root: string, out: string, group: AssetGroup) {
  const parts: Buffer[] = [];
  function record(path: string, size: number) {
    const bytes = readFileSync(join(root, path));
    if (bytes.length !== size) throw Error('Size changed while indexing ' + path);
    const count = blockCount(size);
    for (let i = 0; i < count; i++) {
      const part = count === 1 ? bytes : bytes.subarray(i * BLOCK, (i + 1) * BLOCK);
      parts.push(createHash('sha256').update(part).digest().subarray(0, DIGEST));
    }
  }
  for (const [dir, rows] of group.dirs) {
    for (const [name, raw, gz] of rows) {
      record(dir + name, raw);
      if (gz) record(dir + name + '.gz', gz);
    }
  }
  if (!parts.length) return;
  const bytes = Buffer.concat(parts);
  if (bytes.length > MAX_UPDATES) throw Error('Update index too large: ' + group.id);
  const key = createHash('sha256').update(bytes).digest('hex');
  const file = join(dirname(out), 'updates-' + key + '.bin');
  if (!existsSync(file) || !readFileSync(file).equals(bytes)) writeFileSync(file, bytes);
  group.updates = [key, bytes.length];
}

// Build-time only. Attach verified local alternatives to the original row.
// A missing, stale or unsupported optional cache leaves that row alone.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AssetGroup, Variant } from '../src/common/downloadPlan';
import { BLOCK, DIGEST, MAX_UPDATES, blockCount } from '../src/common/assetUpdates.ts';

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
        const value = JSON.parse(readFileSync(join(root, name), 'utf8'));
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
    } else {
      // Mutable catalog / rig names need a fingerprint for repeat downloads.
      row.push(null, hash.slice(0, 32));
    }
    ids.set(identity, variants.length);
    return variants.push(row) - 1;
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
      const files = read(catalog)?.files as Record<string, unknown> | undefined;
      const item = files?.[tile[2]];
      if (Array.isArray(item) && typeof item[0] === 'string' && /^[a-f0-9]{32}$/.test(item[0]))
        return record('munew-terrain/' + item[0] + '.bin', catalog);
    }
    const part = /^game-assets\/Player\/((?:CW_|HDK_)?)(Helm|Armor|Pant|Glove|Boot)(Class|Male|ElfC?|Monk)([0-9]{2,3})\.glb$/.exec(path);
    if (part) {
      const catalog = 'munew-gear/' + part[1] + part[3] + '.json';
      const item = read(catalog)?.[part[4]];
      if (Array.isArray(item) && typeof item[0] === 'string' && /^[a-f0-9]{32}$/.test(item[0]) &&
          Array.isArray(item[3]) && item[3][slots.indexOf(part[2])] > 0)
        return record('munew-gear/' + item[0] + '.bin', catalog);
    }
  }
  return { variants, replacement, skip: (path: string) => hasRig && path === rig };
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

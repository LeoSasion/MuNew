// Old builds have two fields per file. In v2 a zero gzip size explicitly
// means no sidecar. Optional replacements point into a shared URL table.
export type DownloadRow = [name: string, bytes: number, gzip?: number, variant?: number];
export type AssetGroup = {
  id: string;
  kind: 'core' | 'monsters' | 'audio' | 'icons' | 'map' | 'language';
  name: string;
  world?: number;
  files: number;
  bytes: number;
  transfer: number;
  dirs: [string, DownloadRow[]][];
  updates?: [digest: string, size: number];
  iconList?: [digest: string, size: number];
};
export type Variant = [url: string, bytes: number, catalog?: number | null, hash?: string];
export type AssetsIndex = {
  built: string;
  sidecars: boolean;
  groups: AssetGroup[];
  variants?: Variant[];
};

export type Preferences = {
  gzip: boolean;
  rig: boolean;
  sprites: boolean;
  gear: boolean;
  terrain: boolean;
};

export function preferences(gzip: boolean, localAssets: boolean, localData: boolean): Preferences {
  const query = new URLSearchParams(globalThis.location?.search);
  const rig = localAssets && typeof DecompressionStream !== 'undefined';
  const shared = rig && !query.has('nogz') && !!globalThis.crypto?.subtle;
  return {
    gzip: gzip && !query.has('nogz') && typeof DecompressionStream !== 'undefined',
    rig,
    sprites: localData,
    gear: shared && query.get('sharedGear') === '1',
    terrain: shared && query.get('sharedTerrain') === '1',
  };
}

function usable(url: string, prefs: Preferences) {
  if (url === './game-assets/Player/player-v1.rig') return prefs.rig;
  if (/^\.\/munew-sprites\/[a-f0-9]{24}\.(png|webp)$/.test(url)) return prefs.sprites;
  if (/^\.\/munew-gear\/[a-f0-9]{32}\.bin$/.test(url)) return prefs.gear;
  if (/^\.\/munew-terrain\/[a-f0-9]{32}\.bin$/.test(url)) return prefs.terrain;
  return false;
}

type Original = { url: string; gzip: boolean; compressed?: boolean };
export type Job = {
  url: string;
  bytes: number;
  // An optimized request may replace many files, even across map groups.
  // If it fails each original is needed again.
  hash?: string;
  originals: Map<string, Original>;
  groups: Set<string>;
  catalogs: Set<string>;
};

export function downloadPlan(
  index: AssetsIndex, groups: AssetGroup[], prefs: Preferences,
  legacyCompressed: (url: string) => boolean,
  { extras = [], extraBytes = 0, estimate = false, indexUrl = './assets-index.json' }: {
    extras?: string[]; extraBytes?: number; estimate?: boolean; indexUrl?: string;
  } = {}
) {
  const jobs = new Map<string, Job>();
  const updates = new Map<string, { slot: string; groups: AssetGroup[] }>();
  const catalogs = new Map<string, Variant>();
  const costs = new Map<string, number>();
  const table = index.variants ?? [];
  const seen = new Set<string>();
  let total = 0, listBytes = 0;

  function add(url: string, bytes: number) {
    let job = jobs.get(url);
    if (!job) {
      job = { url, bytes, originals: new Map(), groups: new Set(), catalogs: new Set() };
      jobs.set(url, job);
    }
    return job;
  }

  for (const group of groups) {
    const members = new Map<string, number>();
    let updateBytes = 0;
    if (group.updates) {
      const [key, size] = group.updates;
      const path = indexUrl.slice(0, indexUrl.lastIndexOf('/') + 1) + 'updates-' + key + '.bin';
      const batch = updates.get(path);
      if (batch) batch.groups.push(group);
      else {
        // Keep one verified local index per version and group across releases.
        const slot = indexUrl + '?mu-updates=' + encodeURIComponent(group.id);
        updates.set(path, { slot, groups: [group] });
        total += size;
      }
      updateBytes = size;
    }
    if (group.kind === 'icons' && group.iconList) {
      const size = group.iconList[1];
      if (!group.dirs.length) {
        if (!estimate) throw Error('Item icon index is missing');
        costs.set(group.id, group.transfer + size + updateBytes);
        total += group.transfer + size;
        continue;
      }
      listBytes += size;
      total += size;
    }
    for (const [dir, rows] of group.dirs) {
      for (const [name, bytes, packed, id] of rows) {
        const url = dir + name;
        const gzip = prefs.gzip && (packed === undefined ? !index.variants && legacyCompressed(url) : packed > 0);
        const variant = id === undefined ? undefined : table[id];
        let path = gzip ? url + '.gz' : url;
        let cost = gzip && packed ? packed : bytes;
        let catalog: string | undefined;
        if (variant && usable(variant[0], prefs)) {
          const entry = variant[2] == null ? undefined : table[variant[2]];
          if (entry && /^\.\/munew-(sprites|gear|terrain)\/[a-zA-Z0-9_]+\.json$/.test(entry[0])) {
            catalog = entry[0];
            if (!catalogs.has(catalog)) total += entry[1];
            catalogs.set(catalog, entry);
            members.set(catalog, entry[1]);
          }
          if (catalog || variant[2] == null) [path, cost] = variant;
        }
        members.set(path, cost);
        if (!seen.has(path)) {
          seen.add(path);
          total += cost;
        }
        if (estimate) continue;
        const job = add(path, cost);
        if (variant && path === variant[0]) job.hash = variant[3];
        job.groups.add(group.id);
        if (catalog) job.catalogs.add(catalog);
        job.originals.set(url, { url, gzip, compressed: !!packed || (!!group.updates && legacyCompressed(url)) });
      }
    }
    costs.set(group.id, [...members.values()].reduce((a, b) => a + b, (group.iconList?.[1] ?? 0) + updateBytes));
  }
  // Pack manifests only quote a total size. Apportion that weight once
  // across distinct URLs so progress includes the selected pack.
  const added: Job[] = [];
  for (const url of extras) {
    const gzip = prefs.gzip && legacyCompressed(url);
    const path = gzip ? url + '.gz' : url;
    if (jobs.has(path)) continue;
    const job = add(path, 0);
    job.originals.set(url, { url, gzip });
    added.push(job);
  }
  if (added.length && Number.isSafeInteger(extraBytes) && extraBytes > 0) {
    const average = Math.floor(extraBytes / added.length);
    added.forEach((job, i) => { job.bytes = average + Number(i < extraBytes % added.length); });
    total += extraBytes;
  }
  return { jobs, catalogs, updates, total, costs, listBytes };
}

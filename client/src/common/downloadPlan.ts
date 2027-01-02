import { hdPlan, type HDGroup } from './hdDownloads.ts';
import { modelPath, modelScope } from './modelPath.ts';

// Old builds have two fields per file. In v2 a zero gzip size explicitly
// means no sidecar. Optional replacements point into a shared URL table.
export type DownloadRow = [name: string, bytes: number, gzip?: number, variant?: number | number[]];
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
  modelList?: [digest: string, packed: number, decoded: number];
};

export type Preferences = {
  gzip: boolean;
  rig: boolean;
  sprites: boolean;
  gear: boolean;
  terrain: boolean;
  models?: boolean | 'core';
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
    models: shared && modelScope(query),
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
// A URL only needs deduplication tables once a second row references it.
type SharedJob = {
  originals: Map<string, Original>;
  groups: Set<string>;
  catalogs: Set<string>;
};
type AssetJob = { url: string; bytes: number; hash?: string } &
  ({ original: Original; group?: string; catalog?: string } | SharedJob);

// HD groups already own their aliases; a shared model's originals are
// tracked in models. Neither needs three empty collections per request.
export type Job = AssetJob | HDGroup | { url: string; bytes: number; modelPart: true };

type ModelDownload = Original & { group: string; catalog: string; parts: string[] };

// A model row points to [catalog, body, ...images]. Compare the entire
// group, so repeated images are charged once and a single expensive atlas
// cannot turn a small map selection into a larger download.
type Include = (url: string) => boolean;

function modelChoices(group: AssetGroup, table: Variant[], prefs: Preferences, include?: Include) {
  if (!prefs.models || !['core', 'monsters', 'map'].includes(group.kind)) return;
  const choices = new Map<string, number[]>();
  const unique = new Set<string>();
  let old = 0, cost = 0;
  for (const [dir, rows] of group.dirs) {
    next: for (const [name, bytes, packed, ids] of rows) {
      if (!Array.isArray(ids) || ids.length < 2 || ids.length > 66 || !/^[^/?#]+\.glb$/.test(name)) continue;
      const url = dir + name;
      if (include && !include(url)) continue;
      const location = modelPath(url);
      if (!location || (prefs.models === 'core' && !location.predownloadOnly)) continue;
      // Validate the full row before charging even the first shared URL.
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        if (!Number.isSafeInteger(id)) continue next;
        const row = table[id];
        if (!row || !Number.isSafeInteger(row[1]) || row[1] <= 0 || row[1] > 16 * 1024 * 1024) continue next;
        if (i === 0) {
          if (row[0] !== './munew-models/' + location.folder + '.json' ||
              !/^[a-f0-9]{32}$/.test(row[3] ?? '')) continue next;
        } else if (i === 1 ? !/^\.\/munew-models\/[a-f0-9]{32}\.bin$/.test(row[0])
                           : !/^\.\/munew-models\/[a-f0-9]{32}\.img$/.test(row[0])) continue next;
      }
      choices.set(url, ids);
      old += prefs.gzip && packed ? packed : bytes;
      for (const id of ids) {
        const [path, size] = table[id];
        if (unique.has(path)) continue;
        unique.add(path);
        cost += size;
      }
    }
  }
  return cost < old ? choices : undefined;
}

export function downloadPlan(
  index: AssetsIndex, groups: AssetGroup[], prefs: Preferences,
  legacyCompressed: (url: string) => boolean,
  { extras = [], extraBytes = 0, estimate = false, indexUrl = './assets-index.json', includeCore }: {
    extras?: string[]; extraBytes?: number; estimate?: boolean; indexUrl?: string; includeCore?: Include;
  } = {}
) {
  const jobs = new Map<string, Job>();
  const deferred = new Set<string>();
  const models = new Map<string, ModelDownload>();
  const updates = new Map<string, { slot: string; groups: AssetGroup[] }>();
  const catalogs = new Map<string, Variant>();
  const costs = new Map<string, number>();
  const table = index.variants ?? [];
  const estimated = estimate ? new Set<string>() : undefined;
  let total = 0, listBytes = 0;

  function first(url: string) {
    if ((estimated ?? jobs).has(url)) return false;
    estimated?.add(url);
    return true;
  }

  function add(url: string, bytes: number, original: Original, group?: string, catalog?: string): AssetJob {
    let job = jobs.get(url);
    if (!job || 'urls' in job || 'modelPart' in job) {
      const single = { url, bytes, original, group, catalog };
      jobs.set(url, single);
      return single;
    }
    if ('original' in job) {
      job = { url, bytes: job.bytes, hash: job.hash, originals: new Map([[job.original.url, job.original]]),
        groups: new Set(job.group === undefined ? [] : [job.group]),
        catalogs: new Set(job.catalog ? [job.catalog] : []) };
      jobs.set(url, job);
    }
    job.originals.set(original.url, original);
    if (group !== undefined) job.groups.add(group);
    if (catalog) job.catalogs.add(catalog);
    return job;
  }

  function catalogFor(entry: Variant, members: Map<string, number>) {
    const [path, size] = entry;
    if (!catalogs.has(path)) total += size;
    catalogs.set(path, entry);
    members.set(path, size);
    return path;
  }

  for (const group of groups) {
    const members = new Map<string, number>();
    const include = group.kind === 'core' ? includeCore : undefined;
    const choices = modelChoices(group, table, prefs, include);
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
        // Do not slice group.dirs. Revision blocks and model recipes use
        // positions in the original, unfiltered group.
        if (include && !include(url)) {
          if (!estimate && group.updates) deferred.add(url);
          continue;
        }
        const gzip = prefs.gzip && (packed === undefined ? !index.variants && legacyCompressed(url) : packed > 0);
        const model = choices?.get(url);
        if (model) {
          const catalog = catalogFor(table[model[0]], members);
          const parts = estimate ? undefined : new Array<string>(model.length - 1);
          for (let i = 1; i < model.length; i++) {
            const [path, size] = table[model[i]];
            if (parts) parts[i - 1] = path;
            members.set(path, size);
            if (!first(path)) continue;
            total += size;
            if (parts) jobs.set(path, { url: path, bytes: size, modelPart: true });
          }
          if (parts) models.set(url, { url, gzip, compressed: !!packed || legacyCompressed(url),
            group: group.id, catalog, parts });
          continue;
        }
        const variant = typeof id === 'number' ? table[id] : undefined;
        let path = gzip ? url + '.gz' : url;
        let cost = gzip && packed ? packed : bytes;
        let catalog: string | undefined;
        if (variant && usable(variant[0], prefs)) {
          const entry = variant[2] == null ? undefined : table[variant[2]];
          if (entry && /^\.\/munew-(sprites|gear|terrain)\/[a-zA-Z0-9_]+\.json$/.test(entry[0])) {
            catalog = catalogFor(entry, members);
          }
          if (catalog || variant[2] == null) [path, cost] = variant;
        }
        members.set(path, cost);
        if (first(path)) total += cost;
        if (estimate) continue;
        const job = add(path, cost, { url, gzip, compressed: !!packed || (!!group.updates && legacyCompressed(url)) },
          group.id, catalog);
        if (variant && path === variant[0]) job.hash = variant[3];
      }
    }
    let cost = (group.iconList?.[1] ?? 0) + updateBytes;
    for (const size of members.values()) cost += size;
    costs.set(group.id, cost);
  }
  // Pack manifests only quote a total size. Apportion that weight once
  // across distinct URLs so progress includes the selected pack.
  const hd = hdPlan(extras);
  const added: AssetJob[] = [];
  let extraCount = 0;
  for (const url of extras) {
    const group = hd?.groups.get(url);
    if (group) {
      if (!first(url)) continue;
      if (!estimate) jobs.set(url, group);
      total += group.bytes;
      continue;
    }
    const gzip = prefs.gzip && legacyCompressed(url);
    const path = gzip ? url + '.gz' : url;
    if (!first(path)) continue;
    extraCount++;
    if (!estimate) added.push(add(path, 0, { url, gzip }));
  }
  if (extraCount && Number.isSafeInteger(extraBytes) && extraBytes > 0) {
    const average = Math.floor(extraBytes / extraCount);
    added.forEach((job, i) => { job.bytes = average + Number(i < extraBytes % extraCount); });
    total += extraBytes;
  }
  return { jobs, catalogs, models, updates, total, costs, listBytes, deferred, hdIndex: hd?.save };
}

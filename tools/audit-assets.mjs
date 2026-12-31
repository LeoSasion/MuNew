// Read-only. Keep directory bytes, planned cold downloads and observed
// browser responses separate. Never read payloads or request missing files.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { recommendation } from '../client/src/common/downloadProfiles.ts';
import { downloadPlan } from '../client/src/common/downloadPlan.ts';

function bucket(path) {
  if (path.endsWith('.gz')) return 'gzipSidecars';
  if (path.startsWith('packs/')) return 'hd';
  if (path.startsWith('items/')) return 'icons';
  if (path.startsWith('munew-')) return path.split('/')[0];
  if (/^Data(?:-v097d)?\//.test(path)) return 'data';
  if (path.endsWith('.glb')) return 'models';
  if (/^game-assets(?:-v097d)?\/World\d+\//i.test(path)) return 'terrain';
  if (/\.(?:ogg|mp3|wav)$/i.test(path)) return 'audio';
  if (/\.(?:m?js|wasm|css|html)$/i.test(path)) return 'code';
  return 'other';
}

function directory(root) {
  const categories = new Map();
  let files = 0, bytes = 0;
  function visit(prefix) {
    for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (entry.isDirectory()) visit(path + '/');
      else {
        if (!entry.isFile()) throw Error('Unexpected directory entry: ' + path);
        const size = lstatSync(join(root, path)).size;
        const group = bucket(path);
        const row = categories.get(group) ?? { group, files: 0, bytes: 0 };
        row.files++;
        row.bytes += size;
        categories.set(group, row);
        files++;
        bytes += size;
      }
    }
  }
  visit('');
  return { bytes, files, categories: [...categories.values()].sort((a, b) => b.bytes - a.bytes) };
}

function coldPlan(raw, name, language, s6) {
  const index = JSON.parse(raw);
  if (!index.variants || !index.groups.some(g => g.kind === 'core'))
    throw Error('Missing core or outdated index: ' + name);
  const prefs = { gzip: index.sidecars, sprites: s6, rig: s6, models: false, terrain: false, gear: false };
  const cost = groups => raw.length + downloadPlan(index, groups, prefs, () => false,
    { estimate: true, indexUrl: './' + name }).total;
  const core = g => g.kind === 'core' || g.id === 'language:' + language;
  const hasLanguage = language === 'Eng' || index.groups.some(g => g.id === 'language:' + language);
  const presets = {};
  if (s6 && hasLanguage) for (const mode of ['quick', 'standard']) {
    const { includeCore, suggested } = recommendation(mode, index.groups);
    const groups = index.groups.filter(g => core(g) || suggested.has(g.id));
    const original = cost(groups);
    const bytes = raw.length + downloadPlan(index, groups, prefs, () => false,
      { estimate: true, indexUrl: './' + name, includeCore }).total;
    presets[mode] = { maps: [...suggested], bytes, unrestrictedSameMaps: original,
      savedPercent: +((1 - bytes / original) * 100).toFixed(2) };
  }
  return {
    ...(s6 && hasLanguage ? { presets } : {}),
    language: hasLanguage ? language : null,
    coreAndLanguage: hasLanguage ? cost(index.groups.filter(core)) : null,
    withWorld1: hasLanguage && index.groups.some(g => g.id === 'map:1')
      ? cost(index.groups.filter(g => core(g) || g.id === 'map:1')) : null,
    allGroups: cost(index.groups),
  };
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const n = sorted.length;
  return n ? (sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2 : null;
}

export function summarizeRuns(runs) {
  const groups = new Map();
  for (const row of runs) {
    const key = row.mode + '/' + row.tier + (row.session ? '/quick-session' : '');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups].map(([modeAndTier, samples]) => {
    const good = samples.filter(r => r.valid === true);
    // A pending or unmeasurable body isn't a zero-byte response.
    const known = good.filter(r => !r.session && r.startup?.unknownSize === 0 && r.startup.pending === 0 &&
      r.startup.failed === 0 && Number.isFinite(r.startup.encodedBodyBytes));
    return {
      modeAndTier, samples: samples.length, valid: good.length, completeTransfers: known.length,
      p95Median: median(good.map(r => r.p95)), p99Median: median(good.map(r => r.p99)),
      over50msMedian: median(good.map(r => r.over50ms)),
      worldReadyMsMedian: median(good.map(r => r.worldReadyMs)),
      heroResponseBytesMedian: median(known.map(r => r.startup.encodedBodyBytes)),
    };
  });
}

export function audit(root, language = 'Chi', runs) {
  const dist = directory(root);
  const coldBytes = {};
  for (const [version, name] of [['season6', 'assets-index.json'], ['v097d', 'assets-index-v097d.json']]) {
    const path = join(root, name);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue;
    coldBytes[version] = coldPlan(readFileSync(path), name, language, version === 'season6');
  }
  if (!Object.keys(coldBytes).length) throw Error('No MuNew assets index in ' + root);
  return { dist, coldBytes, observed: runs ? summarizeRuns(runs) : null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: {
    dist: { type: 'string', default: fileURLToPath(new URL('../runtime/client/dist', import.meta.url)) },
    language: { type: 'string', default: 'Chi' }, runs: { type: 'string' },
  } });
  const runs = values.runs && JSON.parse(readFileSync(values.runs, 'utf8'));
  console.log(JSON.stringify(audit(values.dist, values.language, runs), null, 2));
}

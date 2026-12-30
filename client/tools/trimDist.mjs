// Run only against Vite's generated dist, after copy-data and before gzip.
// Never touch either source tree. A custom file with a familiar name is
// still an input: keep it unless its contents match its known counterpart.
import { createHash } from 'node:crypto';
import {
  constants, copyFileSync, existsSync, lstatSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist', import.meta.url));

const settingsFile = fileURLToPath(new URL('../.git/munew.json', import.meta.url));
const settings = manifest(settingsFile);
if (existsSync(settingsFile) && !settings) throw Error('Invalid preparation settings');
const keepHD = new Set(settings?.keep_hd_files ?? []);
const isolated = settings?.isolate_assets === true;
const keepWorldFiles = new Set(settings?.keep_world_files ?? []);

function directory(path) {
  if (!existsSync(path)) return false;
  if (!lstatSync(path).isDirectory()) throw Error('Expected a real directory: ' + path);
  return true;
}

function matches(file, source, skip = 0) {
  if (!existsSync(source) || !lstatSync(source).isFile()) return false;
  const size = statSync(file).size;
  return size > 0 && size + skip === statSync(source).size &&
    readFileSync(file).equals(readFileSync(source).subarray(skip));
}

function trimWorlds(suffix) {
  const root = join(dist, 'game-assets' + suffix);
  if (!directory(root)) return;
  const data = join(dist, 'Data' + suffix);
  const local = directory(data);
  let removed = 0, bytes = 0;
  for (const world of readdirSync(root)) {
    if (!/^World\d+$/.test(world)) continue;
    const folder = join(root, world);
    if (!directory(folder)) continue;
    const original = join(data, world);
    const copied = local && directory(original);
    const names = readdirSync(folder, { withFileTypes: true }).filter(e => e.isFile());
    // A wrapper may itself be a duplicate. Check its image before
    // removing anything regardless of directory enumeration order.
    const copies = [];
    const wrappers = new Map(names.map(({ name }) => [name.toLowerCase(), name]));
    for (const { name } of names) {
      if (!suffix && keepWorldFiles.has('game-assets/' + world + '/' + name)) continue;
      const file = join(folder, name);
      const mid = /^(.*)\.(jpe?g|tga)$/i.exec(name);
      if (mid) {
        const tga = mid[2].toLowerCase() === 'tga';
        const other = wrappers.get(mid[1].toLowerCase() + (tga ? '.ozt' : '.ozj'));
        if (!other || !matches(file, join(folder, other), tga ? 4 : 24)) continue;
      } else {
        // Minimap and weather loaders resolve these specific names under
        // Data/. Keep all terrain/grass inputs in game-assets/.
        if (!copied || !/^(mini_map\.ozt|minimap\.bmd|leaf0[12]\.oz[jt])$/i.test(name) ||
            !matches(file, join(original, name))) continue;
      }
      copies.push(file);
    }
    for (const file of copies) {
      bytes += statSync(file).size;
      unlinkSync(file);
      removed++;
    }
  }
  console.log(`trim-dist: game-assets${suffix} removed ${removed} verified copies (${bytes} bytes)`);
}

function manifest(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 2 * 1024 * 1024) return;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
  }
}

// The label (including its dimensions and container) is part of the game's
// lookup key. Only the path on the right of that lookup may be shared.
function planPack(root, info) {
  const dir = join(root, info.id);
  if (!directory(dir)) return;
  const path = join(dir, 'pack.json');
  const pack = manifest(path);
  if (pack?.id !== info.id || pack.name !== info.name || !pack.textures ||
      typeof pack.textures !== 'object' || Array.isArray(pack.textures)) return;
  const textures = Object.entries(pack.textures);
  const names = [...new Set(Object.values(pack.textures))];
  if (!isolated && (textures.length !== info.textures || names.length !== textures.length)) return;
  const seen = new Set();
  for (const name of names) {
    if (typeof name !== 'string' || !name.endsWith('.webp') ||
        !name.split('/').every(part => /^[\w-][\w .-]*$/.test(part) && !/[ .]$/.test(part))) return;
    // Never unlink a differently cased spelling of the retained file.
    if (seen.has(name.toLowerCase())) return;
    seen.add(name.toLowerCase());
  }

  const byContent = new Map(), aliases = new Map();
  const outputs = new Map(), copies = [];
  const prune = process.env.MU_PRUNE_PACKS === '1';
  let total = 0, bytes = 0;
  // Use an existing, short URL to keep old downloads useful. Resolve ties
  // in manifest order so a rebuild does not depend on directory order.
  for (const name of names.sort((a, b) => a.length - b.length)) {
    const parts = name.split('/');
    const file = parts.pop();
    let parent = dir;
    for (const part of parts) {
      parent = join(parent, part);
      if (!directory(parent)) return;
    }
    const source = join(parent, file);
    const stat = lstatSync(source, { throwIfNoEntry: false });
    if (!stat?.isFile() || !stat.size || stat.size > 16 * 1024 * 1024) return;
    const data = readFileSync(source);
    const hash = createHash('sha256').update(data).digest('hex');
    if (isolated) {
      // On a versioned deployment give even a singleton the same stable URL
      // it would have with peers. Otherwise keep every original URL intact.
      const dest = prune && !keepHD.has('packs/' + info.id + '/' + name)
        ? 'munew-' + hash + '.webp' : name;
      if (dest !== name) {
        aliases.set(name, dest);
        copies.push(source);
      }
      if (!outputs.has(dest)) {
        outputs.set(dest, source);
        bytes += data.length;
      } else if (!data.equals(readFileSync(outputs.get(dest)))) {
        throw Error('Texture collision in ' + info.id);
      }
      continue;
    }
    total += data.length;
    const first = byContent.get(hash);
    if (first) {
      if (!data.equals(readFileSync(join(dir, first)))) return;
      aliases.set(name, first);
    } else {
      byContent.set(hash, name);
      bytes += data.length;
    }
  }
  if (isolated) {
    if (!aliases.size && info.bytes === bytes && info.textures === textures.length) return;
    const create = [];
    for (const [name, source] of outputs) {
      const target = join(dir, name);
      if (target === source) continue;
      if (lstatSync(target, { throwIfNoEntry: false })) {
        if (!matches(source, target)) throw Error('Conflicting HD texture: ' + name);
      } else create.push([source, target]);
    }
    for (const [label, name] of textures) pack.textures[label] = aliases.get(name) ?? name;
    info.textures = textures.length;
    return { path, pack, bytes, copies, create };
  }
  if (!aliases.size || total !== info.bytes || bytes > total * 0.9) return;
  for (const [label, name] of textures) pack.textures[label] = aliases.get(name) ?? name;
  return { path, pack, bytes, copies: [...aliases.keys()].map(name => join(dir, name)) };
}

// Replace the directory entry rather than modifying any hard-linked source.
function publish(path, data) {
  const temp = path + '.munew-tmp';
  writeFileSync(temp, JSON.stringify(data), { flag: 'wx' });
  renameSync(temp, path);
}

function sharePacks() {
  const root = join(dist, 'packs');
  if (!directory(root)) return;
  const path = join(root, 'index.json');
  const index = manifest(path);
  if (!Array.isArray(index?.packs)) return;
  const plans = [];
  for (const info of index.packs) {
    if (!['upscaled-512', 'upscaled-1024'].includes(info?.id) ||
        info.name !== 'Upscaled ' + info.id.slice(9) ||
        index.packs.some(other => other !== info && other?.id === info.id)) continue;
    const plan = planPack(root, info);
    if (!plan) continue;
    console.log(`trim-dist: ${info.id} shares ${plan.copies.length} images (${info.bytes} -> ${plan.bytes} bytes)`);
    info.bytes = plan.bytes;
    plans.push(plan);
  }
  if (!plans.length) return;
  for (const plan of plans) for (const [source, target] of plan.create ?? [])
    copyFileSync(source, target, constants.COPYFILE_EXCL);
  for (const plan of plans) publish(plan.path, plan.pack);
  publish(path, index);
  // Older clients may still be running with a cached pack.json. Only prune
  // physical copies on deployments using a fresh versioned path.
  if (process.env.MU_PRUNE_PACKS === '1')
    for (const plan of plans) for (const file of plan.copies) unlinkSync(file);
}

// Keep the optional packs as a separate payload. On subsequent builds
// reuse only an identical export, never overwrite a locally edited pack.
function splitPacks() {
  const from = join(dist, 'packs');
  const to = fileURLToPath(new URL('../dist-packs', import.meta.url));
  if (!directory(from)) return;
  if (!directory(to)) {
    renameSync(from, to);
  } else {
    const files = [];
    function compare(name) {
      const dir = join(from, name), out = join(to, name);
      if (!directory(out) || readdirSync(dir).length !== readdirSync(out).length)
        throw Error('Existing dist-packs differs. Move it before rebuilding.');
      for (const item of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, item.name);
        if (item.isDirectory()) compare(join(name, item.name));
        else if (item.isFile() && matches(path, join(out, item.name))) files.push(path);
        else throw Error('Existing dist-packs differs at ' + path);
      }
    }
    compare('');
    for (const file of files) unlinkSync(file);
  }
  console.log('trim-dist: optional textures in dist-packs. Mount at /packs/ to enable.');
}

if (!directory(dist) || !existsSync(join(dist, 'index.html'))) throw Error('Expected a Vite build');
if (process.env.MU_FULL_DIST !== '1') {
  trimWorlds('');
  trimWorlds('-v097d');
  sharePacks();
  if (process.env.MU_SPLIT_PACKS === '1') splitPacks();
}

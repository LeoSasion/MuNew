// Run only against Vite's generated dist, after copy-data and before gzip.
// Never touch either source tree. A custom file with a familiar name is
// still an input: keep it unless its contents match its known counterpart.
import {
  existsSync, lstatSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist', import.meta.url));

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

// Keep the optional packs intact as a separate payload. On subsequent builds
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
  if (process.env.MU_SPLIT_PACKS === '1') splitPacks();
}

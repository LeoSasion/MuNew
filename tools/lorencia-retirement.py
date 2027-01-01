"""Read-only ObjectN GLB retirement scenarios. No change is made to the client.

Run after prepare.py with python3 -B tools/lorencia-retirement.py.
--world takes the asset directory number (Devias is World3), not a map ID.
Use --placements to count map references with the prepared game's own parser.
Only World1 has built-in candidates. A custom --profile JSON must name its
world, the object ID and every (image name, vertex count) pair for each GLB.
Example shape: {"world":3,"models":{"Example.glb":[5,[["stone",36]]]}}
Archive measurements are ObjectN GLBs alone, not a complete release or patch.
"""
import argparse
from contextlib import redirect_stdout
import gzip
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import asset_refs
import compact
import model_codec
import release


def prefixes(world):
    return f'game-assets/Object{world}/', f'game-assets-v097d/Object{world}/'


S6, OTHER = prefixes(1)
# S6 tree and grass models selected by the rules in lorenciaRay/wilds.ts.
# These are potential inputs, NOT removals. Positions, grouped draws, the
# player's region and the active texture pack affect runtime eligibility.
# tuple = (terrain object ID, sorted (surface name, vertex count) pairs)
PROFILE = {
    'Tree03.glb': (2, [('tree_03', 819)]),
    'Tree04.glb': (3, [('tree_03', 819)]),
    'Tree07.glb': (6, [('tree_03', 252), ('tree_04', 18)]),
    'Tree09.glb': (8, [('tree_07', 720)]),
    'Tree10.glb': (9, [('tree_07', 1440)]),
    'Tree11.glb': (10, [('tree_03', 75), ('tree_06', 432)]),
    'Grass03.glb': (22, [('tree_01', 288), ('tree_02', 96)]),
    'Grass04.glb': (23, [('tree_01', 288), ('tree_02', 96)]),
    'Grass05.glb': (24, [('tree_09', 336)]),
    'Grass06.glb': (25, [('tree_09', 336)]),
}


def load_profile(path, world):
    data = json.loads(path.read_text(encoding='utf-8'))
    if (not isinstance(data, dict) or type(data.get('world')) is not int
            or data['world'] != world or not isinstance(data.get('models'), dict)):
        raise ValueError(f'Expected profile for World{world} with a models object')
    profile, ids = {}, set()
    for name, entry in data['models'].items():
        if (not name.endswith('.glb') or '/' in name or '\\' in name
                or not isinstance(entry, list) or len(entry) != 2):
            raise ValueError(f'Invalid model entry: {name}')
        model, parts = entry
        if (type(model) is not int or not 0 <= model <= 32767 or model in ids
                or not isinstance(parts, list) or not parts
                or not all(isinstance(p, list) and len(p) == 2 and isinstance(p[0], str)
                           and p[0] and type(p[1]) is int and p[1] > 0 and p[1] % 3 == 0
                           for p in parts)):
            raise ValueError(f'Invalid or duplicate object ID or primitive list: {name}')
        ids.add(model)
        profile[name] = model, sorted(tuple(p) for p in parts)
    return profile


def signature(raw, world=1):
    prefix = f'Object{world}/'
    parsed = model_codec.document(raw)
    if not parsed:
        raise ValueError('Expected a GLB with a binary chunk')
    doc, _ = parsed
    result = []
    for mesh in doc['meshes']:
        for part in mesh['primitives']:
            mat = doc['materials'][part['material']]['pbrMetallicRoughness']
            texture = doc['textures'][mat['baseColorTexture']['index']]
            src = texture.get('extensions', {}).get('EXT_texture_webp', texture)['source']
            label = doc['images'][src]['name']
            if not label.startswith(prefix) or 'indices' in part or part.get('mode', 4) != 4:
                raise ValueError(f'Unexpected Object{world} primitive')
            count = doc['accessors'][part['attributes']['POSITION']]['count']
            result.append((label[len(prefix):], count))
    return sorted(result)


def placements(client, work, world=1):
    """Use the same map reader as the renderer. No separate file codec."""
    terrain = release.location(client / f'public/game-assets/World{world}/EncTerrain{world}.obj')
    if not terrain.is_file():
        raise ValueError(f'Missing {terrain.name} for World{world}. Retry without --placements.')
    reader = work / 'map.cjs'
    subprocess.run([client / 'node_modules/.bin/esbuild',
                    client / 'src/common/terrain/parseTerrainObjects.ts',
                    '--bundle', '--platform=node', '--format=cjs', '--log-level=warning',
                    '--outfile=' + str(reader)], check=True)
    code = """
const { parseTerrainObjects } = require(process.argv[1]);
const rows = parseTerrainObjects(require('node:fs').readFileSync(process.argv[2]));
const counts = {};
for (const { id } of rows) counts[id] = (counts[id] || 0) + 1;
console.log(JSON.stringify(counts));
"""
    text = subprocess.check_output(['node', '-e', code, reader, terrain], text=True)
    return json.loads(text.splitlines()[-1])


def files_in(public, prefix):
    root = release.location(public / prefix)
    if not root.is_dir():
        return {}
    rows, _ = release.inventory(root)
    return {prefix + k: v for k, v in rows.items() if '/' not in k and k.endswith('.glb')}


def scenario(public, files, omit, work):
    """Repack both selections so that duplicate images and cross-edition
    references are reassigned by release.py before the difference is taken."""
    # Keep the release manifest in S6 then 0.97d order for reproducible sizes.
    folders = dict.fromkeys(k.rsplit('/', 1)[0] for k in files)
    dirs = [p for folder in folders for p in (folder.split('/')[0], folder)]

    def size(target, members):
        with redirect_stdout(io.StringIO()):
            return release.pack(public, target, selection=(members, dirs))[0]

    with tempfile.TemporaryDirectory(dir=work) as temp:
        before = size(Path(temp) / 'baseline.mu', files)
        after = (size(Path(temp) / 'without.mu', {k: v for k, v in files.items() if k not in omit})
                 if omit else before)
    return dict(before=before, after=after, delta=before - after)


def shared_storage(public, files, work):
    """Keep both URLs. Only the two models directories enter the experiment."""
    source, target, restored = (work / name for name in ('both', 'compact', 'restored'))
    for name in files:
        out = source / name
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(public / name, out)
    with redirect_stdout(io.StringIO()):
        compact.pack(source, target)
        compact.unpack(target, restored)
    if release.inventory(restored)[0] != files:
        raise ValueError('Restored GLBs differ from the original inventory')
    before = sum(v[0] for v in files.values())
    after = sum(v[0] for v in release.inventory(target)[0].values())
    stored = len(release.inventory(target / 'files')[0])
    return dict(original_paths=len(files), physical_files=stored, before=before,
                including_catalog=after, delta=before - after, restored_verified=True)


def audit(client, count_placements=False, *, world=1, profile_path=None):
    if type(world) is not int or not 1 <= world <= 9999:
        raise ValueError('Expected a World directory number from 1 to 9999')
    s6, legacy = prefixes(world)
    if profile_path is not None:
        profile = load_profile(Path(profile_path), world)
        blockers = ['Scenario only. Verify object IDs, shared maps and fallback before removal.']
    elif world == 1:
        profile = PROFILE
        blockers = ['wilds.ts reads original geometry', 'captureLive and fallback retain original scene']
    else:
        profile = {}
        blockers = [f'No replacement profile for World{world}. Inventory only.']
    public = client / 'public'
    files = files_in(public, s6)
    if not files:
        raise ValueError(f'Missing S6 Object{world} GLBs')
    other = files_in(public, legacy)
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        counts = placements(client, work, world) if count_placements else None
        candidates = {}
        for name, (model, expected) in profile.items():
            path = s6 + name
            if path not in files:
                raise ValueError(f'Missing profile model {path}')
            raw = (public / path).read_bytes()
            try:
                actual = signature(raw, world)
            except (KeyError, IndexError, TypeError, AttributeError) as error:
                raise ValueError(f'Unsupported S6 model layout in {path}') from error
            if actual != expected:
                raise ValueError(f'Unexpected S6 model layout in {path}. Review profile.')
            candidates[path] = dict(model_id=model, raw=len(raw), sha256=files[path][1],
                                    gzip9=len(gzip.compress(raw, compresslevel=9, mtime=0)))
            if counts is not None:
                candidates[path]['placements'] = counts.get(str(model), 0)
        archives = {'s6': scenario(public, files, candidates, work)}
        storage = None
        if other:
            storage = shared_storage(public, files | other, work)
            archives['both_editions_retire_s6_only'] = scenario(public, files | other, candidates, work)

    refs = asset_refs.scan(client, files)
    embedded = asset_refs.embedded(client, files)
    shared = [names for names in embedded.values() if any(n in candidates for n in names)
              and any(n not in candidates for n in names)]
    # Preserve the original World1 report for budget comparisons.
    count_key = 'world1_placements' if world == 1 else 'world_placements'
    return dict(
        scope=f'Object{world} GLBs only. No gzip sidecars, caches, packs, indexes or replacement data in .mu.',
        blocked_by=blockers,
        actual_removed_bytes=0,
        s6=dict(glbs=len(files), raw=sum(v[0] for v in files.values()),
                **{count_key: sum(counts.values()) if counts is not None else None},
                shared_model_catalog=(public / f'munew-models/Object{world}.json').exists(),
                identical_v097d=sum(other.get(legacy + k[len(s6):]) == v for k, v in files.items())),
        dual_edition_compact_storage=storage,
        static_references={k: refs[k] for k in sorted(files) if k in refs},
        embedded_images_shared_with_retained=shared,
        profile=candidates,
        profile_placements=(sum(c['placements'] for c in candidates.values())
                            if counts is not None else None),
        hypothetical=dict(raw=sum(c['raw'] for c in candidates.values()),
                          gzip9=sum(c['gzip9'] for c in candidates.values()), archives=archives),
    )


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--world', type=int, default=1, help='Asset world number (default 1)')
    parser.add_argument('--profile', type=Path, help='Explicit replacement candidates for this world')
    parser.add_argument('--placements', action='store_true', help='Requires Node and client esbuild')
    args = parser.parse_args()
    try:
        result = audit(ROOT / 'runtime/client', args.placements, world=args.world, profile_path=args.profile)
    except (OSError, ValueError, subprocess.CalledProcessError) as e:
        parser.error(str(e))
    print(json.dumps(result, indent=2))

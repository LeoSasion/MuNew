"""Optional local cache for the S6 tile JPEGs, light maps and grass ramps."""
import base64
from collections import defaultdict
import gzip
import hashlib
from io import BytesIO
import json
import subprocess
from pathlib import Path
import re

from art import Image, publish, read_index
from grass import grass_ramp

TILE = re.compile(r'(?:TerrainLight|Tile(?:Grass0[12]|Ground0[123]|Water0[12]|Wood01|Rock0[1-7]))\.OZJ')
PACK_LIMIT = 2 * 1024 * 1024
PREFIX = 16 * 1024


def digest(data):
    return hashlib.sha256(data).hexdigest()


def batches(items):
    group, size = [], 0
    for sha, paths in items:
        length = paths[0].stat().st_size
        if group and (size + length > PACK_LIMIT or len(group) == 32):
            yield group
            group, size = [], 0
        group.append((sha, paths))
        size += length
    if group:
        yield group


def encode(group, worlds):
    # Keep the JPEG headers and first scans close together within gzip's
    # sliding window. The rest of each OZJ stays contiguous, with no re-encode.
    heads, tails = bytearray(), bytearray()
    entries = []
    for sha, paths in group:
        raw = paths[0].read_bytes()
        if digest(raw) != sha:
            raise ValueError(f'Tile changed during preparation: {paths[0]}')
        entries.append((sha, paths, len(raw), len(heads), len(tails)))
        heads.extend(raw[:PREFIX])
        tails.extend(raw[PREFIX:])
    size = len(heads) + len(tails)
    packed = gzip.compress(heads + tails, compresslevel=9, mtime=0)
    key = digest(packed)[:32]
    records = {}
    for sha, paths, length, head, tail in entries:
        for path in paths:
            records[path] = [key, size, sha, length, head, len(heads) + tail, worlds]
    return key + '.bin', packed, records, size


def terrain_usage(client):
    """Optional: no new requirement for source-only or Python-only builds."""
    if not Image or not (Path(client) / 'src/maps/layers.ts').is_file():
        return {}
    script = Path(__file__).resolve().parent / 'tools/terrain-layers.mjs'
    try:
        run = subprocess.run(['node', '--experimental-transform-types', str(script), str(client)],
                             capture_output=True, timeout=60, check=True)
        data = json.loads(run.stdout)
        if isinstance(data, dict):
            return data
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    print('Terrain slot scan unavailable. Keeping all tiles (requires Node 22.18+).')
    return {}


def layer_plan(usage, sizes):
    """Keep a representative of every native size, even if no cell uses it."""
    if not usage:
        return
    slots, cells = usage['slots'], usage['cells']
    if (not 1 <= len(slots) <= 16 or len(cells) != 16 or
            any(name not in sizes for name in slots) or
            any(type(bits) is not int or not 0 <= bits < 1 << len(slots) for bits in cells)):
        return
    mask = 0
    for bits in cells:
        mask |= bits
    if not mask:
        return
    used = {name for i, name in enumerate(slots) if mask & (1 << i)}
    # Preserve the original slot count, GPU array dimensions and UV scale.
    # Repeated filenames are a single request irrespective of their slot.
    representatives = {sizes[name]: i for i, name in enumerate(slots) if name in used}
    aliases = {}
    for i, name in enumerate(slots):
        representative = representatives.setdefault(sizes[name], i)
        if representative == i:
            used.add(name)
        if name not in used:
            aliases[name] = slots[representative]
    return [cells, aliases]


def pack_terrain(client):
    public = Path(client) / 'public'
    root, dest = public / 'game-assets', public / 'munew-terrain'
    if public.is_symlink() or root.is_symlink() or dest.is_symlink():
        raise ValueError('Refusing to follow symlinks in the terrain cache')
    dest.mkdir(parents=True, exist_ok=True)
    usage = terrain_usage(client)
    catalogs, sources = {}, defaultdict(list)
    for folder in sorted(root.glob('World*')):
        if not re.fullmatch('World[0-9]+', folder.name) or folder.is_symlink() or not folder.is_dir():
            continue
        ramp = grass_ramp(folder)
        entry = {'files': {}}
        if ramp is not None:
            entry['grass'] = [ramp, digest(base64.b64decode(ramp))]
        catalogs[folder.name] = entry
        files, sizes = {}, {}
        for path in sorted(folder.glob('*.OZJ')):
            if (not TILE.fullmatch(path.name) or path.is_symlink() or not path.is_file()
                    or not 28 <= path.stat().st_size <= PACK_LIMIT):
                continue
            raw = path.read_bytes()
            if raw[24:26] == b'\xff\xd8':
                files[path] = digest(raw)
                if usage.get(folder.name) and path.name.startswith('Tile'):
                    try:
                        with Image.open(BytesIO(raw[24:]), formats=['JPEG']) as image:
                            sizes[path.name] = image.size
                    except (OSError, ValueError, Image.DecompressionBombError):
                        pass
        plan = layer_plan(usage.get(folder.name), sizes)
        omit = {}
        if plan:
            entry['layers'] = plan
            omit = plan[1]
        for path, sha in files.items():
            if path.name not in omit:
                sources[sha].append(path)

    # Only group images used by the same set of maps. A shared image gets
    # one URL and never drags another map's private art into a cold load.
    groups = defaultdict(list)
    for sha, paths in sources.items():
        worlds = frozenset(p.parent.name for p in paths)
        groups[worlds].append((sha, paths))

    state = Path(client) / '.git/munew-terrain.json'
    previous, active = read_index(state), {}

    def write(name, data):
        publish(dest / name, data)
        active[name] = digest(data)

    for worlds, items in groups.items():
        for group in batches(items):
            name, packed, files, size = encode(group, len(worlds))
            # Avoid adding a sidecar if gzip and new index entries cost more
            # than the originals on the first visit.
            if len(packed) + 192 * len(group) >= size:
                continue
            write(name, packed)
            for path, entry in files.items():
                catalogs[path.parent.name]['files'][path.name] = entry

    for world, catalog in catalogs.items():
        write(world + '.json', json.dumps(catalog, separators=(',', ':')).encode())
    if state.parent.is_dir():
        publish(state, json.dumps(active, sort_keys=True).encode())
        for name in previous.keys() - active.keys():
            if re.fullmatch(r'(?:[a-f0-9]{32}\.bin|World[0-9]+\.json)', name):
                path = dest / name
                if not path.is_symlink() and path.is_file() and digest(path.read_bytes()) == previous[name]:
                    path.unlink()
    total = sum((dest / name).stat().st_size for name in active)
    print(f'Shared terrain: {len(catalogs)} worlds, {len(active) - len(catalogs)} packs, {total} bytes')

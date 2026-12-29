"""Optional, lossless shared-image cache for local S6 map props."""
from collections import Counter
import gzip
import hashlib
import json
from pathlib import Path
import re
import struct

from art import publish, read_index

# Keep small textures inline: a separate request can cost more than it saves.
MIN_TEXTURE = 2048
MAX_MODEL = 8 * 1024 * 1024
MAX_IMAGES = 64
CHUNK = re.compile(r"[0-9a-f]{32}\.(?:bin|img)")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def images(raw):
    """Absolute ranges of embedded images. Never rewrite glTF metadata."""
    if not 28 <= len(raw) <= MAX_MODEL:
        return []
    magic, version, size, length, kind = struct.unpack_from('<4sIII4s', raw)
    end = 20 + length
    if (magic != b'glTF' or version != 2 or size != len(raw) or kind != b'JSON'
            or length % 4 or end + 8 > size):
        return []
    binary, kind = struct.unpack_from('<I4s', raw, end)
    start = end + 8
    if kind != b'BIN\0' or binary + start != size:
        return []
    regions = set()
    try:
        doc = json.loads(raw[20:end])
        for image in doc.get('images', []):
            view_id = image.get('bufferView')
            if view_id is None:
                continue
            if type(view_id) is not int or view_id < 0:
                return []
            view = doc['bufferViews'][view_id]
            offset, count = view.get('byteOffset', 0), view['byteLength']
            if (view.get('buffer') != 0 or type(offset) is not int or type(count) is not int
                    or offset < 0 or count < 1 or offset + count > binary):
                return []
            if count >= MIN_TEXTURE:
                regions.add((start + offset, count))
            if len(regions) > MAX_IMAGES:
                return []
    except (ValueError, IndexError, KeyError, TypeError, AttributeError, RecursionError):
        return []
    result = []
    for offset, count in sorted(regions):
        if offset < start:
            return []
        start = offset + count
        result.append((offset, count, digest(raw[offset:start])[:32]))
    return result


def pack_models(client):
    public = Path(client) / 'public'
    root, dest = public / 'game-assets', public / 'munew-models'
    if public.is_symlink() or root.is_symlink() or dest.is_symlink():
        raise ValueError('Refusing to follow symlinks in the model cache')
    dest.mkdir(parents=True, exist_ok=True)
    # Count across folders without keeping every map's GLBs in memory.
    uses = Counter()
    sources = {}
    for folder in sorted(root.glob('Object*')):
        if not re.fullmatch('Object[0-9]+', folder.name) or folder.is_symlink():
            continue
        sources[folder.name] = {}
        for path in sorted(folder.glob('*.glb')):
            if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_MODEL:
                continue
            regions = images(path.read_bytes())
            if regions:
                uses.update({key for _, _, key in regions})
                sources[folder.name][path] = regions

    manifests = {}
    # Allocate the cost of each image only among models that actually
    # reference it in the final cache. Remove unprofitable candidates until
    # stable: dropping one model can leave another paying for a whole image.
    candidates = {}
    for folder, files in sources.items():
        manifests[folder + '.json'] = {}
        for path, regions in files.items():
            shared = [(i, n, key) for i, n, key in regions if uses[key] > 1]
            if not shared:
                continue
            raw = path.read_bytes()
            body = bytearray(raw)
            for i, n, key in shared:
                if digest(raw[i:i+n])[:32] != key:
                    raise ValueError(f'Model changed during preparation: {path}')
                body[i:i+n] = bytes(n)
            # Keep GLB offsets, padding and unknown attributes intact.
            data = gzip.compress(body, compresslevel=9, mtime=0)
            old = len(gzip.compress(raw, compresslevel=9, mtime=0))
            entry = [digest(raw), digest(data)[:32], len(raw), shared]
            overhead = len(json.dumps({path.name: entry}, separators=(',', ':')))
            candidates[path] = (old, data, entry, overhead)

    while candidates:
        uses = Counter(key for _, _, entry, _ in candidates.values()
                       for _, _, key in entry[3])
        rejected = [path for path, (old, data, entry, overhead) in candidates.items()
                    if len(data) + overhead + sum(n / uses[k] for _, n, k in entry[3]) >= old]
        if not rejected:
            break
        for path in rejected:
            del candidates[path]

    baseline = 0
    chunks = set()
    for path, (old, data, entry, _) in candidates.items():
        baseline += old
        name = entry[1] + '.bin'
        publish(dest / name, data)
        chunks.add(name)
        raw = path.read_bytes()
        if digest(raw) != entry[0]:
            raise ValueError(f'Model changed during preparation: {path}')
        for i, n, key in entry[3]:
            if key + '.img' not in chunks:
                publish(dest / (key + '.img'), raw[i:i+n])
                chunks.add(key + '.img')
        manifests[path.parent.name + '.json'][path.name] = entry

    # Retire only our own old files, after all new chunks and indexes are live.
    state = Path(client) / '.git/munew-models.json'
    old = read_index(state)
    for index in old:
        if re.fullmatch(r'Object[0-9]+\.json', index):
            manifests.setdefault(index, {})
    total = sum((dest / name).stat().st_size for name in chunks)
    for index, entries in manifests.items():
        data = json.dumps(entries, separators=(',', ':')).encode()
        publish(dest / index, data)
        total += len(data)
    if state.parent.is_dir():
        publish(state, json.dumps(dict.fromkeys(sorted(chunks | manifests.keys()), 1)).encode())
        for name in old.keys() - chunks:
            if CHUNK.fullmatch(name):
                target = dest / name
                if (not target.is_symlink() and target.is_file()
                        and digest(target.read_bytes())[:32] == name[:32]):
                    target.unlink()
    count = sum(len(x) for x in manifests.values())
    print(f'Shared models: {count} GLBs, gzip {baseline} -> cache {total} bytes including catalogs')

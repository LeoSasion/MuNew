"""Build optional S6 equipment sets. Never quantize a vertex or modify a GLB."""
from collections import defaultdict
import gzip
import hashlib
import json
from pathlib import Path
import re
import struct

from art import publish, read_index

SLOTS = ('Helm', 'Armor', 'Pant', 'Glove', 'Boot')
NAME = re.compile(r'((?:CW_|HDK_)?)(Helm|Armor|Pant|Glove|Boot)(Class|Male|ElfC?|Monk)([0-9]{2,3})\.glb')
LIMIT = 1024 * 1024
LENGTH = struct.Struct('<I')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def compress(data):
    return gzip.compress(data, compresslevel=9, mtime=0)


def sections(raw):
    """Split along bufferViews. Keep the JSON, alignment and unused gaps verbatim."""
    if len(raw) < 28:
        return
    magic, version, size, length, kind = struct.unpack_from('<4sIII4s', raw)
    start = 28 + length
    if (magic != b'glTF' or version != 2 or size != len(raw) or kind != b'JSON'
            or length % 4 or start > size):
        return
    binary, kind = struct.unpack_from('<I4s', raw, start - 8)
    if binary + start != size or kind != b'BIN\0':
        return
    try:
        doc = json.loads(raw[20:start-8])
        images = {image.get('bufferView') for image in doc.get('images', [])}
        spans = []
        for i, view in enumerate(doc['bufferViews']):
            at, n, stride = view.get('byteOffset', 0), view['byteLength'], view.get('byteStride', 0)
            if (view.get('buffer') != 0 or any(type(x) is not int for x in (at, n, stride))
                    or n < 1 or at < 0 or at + n > binary or len(spans) >= 64):
                return
            if i in images or not 24 <= stride <= 64 or n % stride:
                stride = 0
            spans.append((start + at, n, 3 if i in images else 2 if stride else 1, stride))
    except (ValueError, TypeError, IndexError, KeyError, AttributeError, RecursionError):
        return
    result = [(0, 0, raw[:start])]
    cursor = start
    for at, n, kind, stride in sorted(spans):
        if at < cursor:
            return
        if at > cursor:
            result.append((1, 0, raw[cursor:at]))
        result.append((kind, stride, raw[at:at+n]))
        cursor = at + n
    if cursor < size:
        result.append((1, 0, raw[cursor:]))
    return result


def vertices(data, stride):
    """Index identical rows, then group corresponding byte ranges for gzip."""
    rows = {}
    indices = []
    for i in range(0, len(data), stride):
        row = data[i:i+stride]
        indices.append(rows.setdefault(row, len(rows)))
    width = 1 if len(rows) <= 256 else 2
    if len(rows) * stride + len(indices) * width >= len(data):
        return len(data), data
    packed = bytearray(struct.pack(f'<{len(indices)}{"B" if width == 1 else "H"}', *indices))
    # Position, UV, normal and any remaining attributes. These are just
    # contiguous bytes, so other layouts round-trip identically as well.
    for a, b in ((0, 12), (12, 16), (16, 24), (24, stride)):
        if b > a:
            packed.extend(b''.join(row[a:b] for row in rows))
    return [len(data), stride, len(rows)], packed


def encode(files, blocks, indexed):
    layout, payload = [], bytearray()
    for _, stride, data in blocks:
        spec, encoded = vertices(data, stride) if indexed and stride else (len(data), data)
        layout.append(spec)
        payload.extend(encoded)
    header = json.dumps([layout, files], separators=(',', ':')).encode()
    raw = LENGTH.pack(len(header)) + header + payload
    if len(raw) <= LIMIT:
        return compress(raw), len(raw)


def build_group(paths):
    if sum(p.stat().st_size for p in paths.values()) > LIMIT:
        return
    costs = [0] * len(SLOTS)
    # Keep headers close together so the shared skeleton descriptions fit
    # inside gzip's history window. Each unique section appears just once.
    blocks, originals = {}, {}
    for slot, path in sorted(paths.items()):
        raw = path.read_bytes()
        pieces = sections(raw)
        if not pieces or len(pieces) > 128:
            return
        costs[slot] = len(compress(raw))
        originals[path.name] = (len(raw), digest(raw), pieces)
        blocks.update(dict.fromkeys(pieces))
    if len(blocks) > 256:
        return
    ordered = sorted(blocks, key=lambda p: p[0])
    ids = {block: i for i, block in enumerate(ordered)}
    files = {name: [size, sha, [ids[p] for p in pieces]]
             for name, (size, sha, pieces) in originals.items()}
    trials = [encode(files, ordered, indexed) for indexed in (False, True)]
    choices = [choice for choice in trials if choice]
    if choices:
        data, size = min(choices, key=lambda choice: len(choice[0]))
        if len(data) + 512 < sum(costs):
            return data, size, costs


def pack_gear(client):
    public = Path(client) / 'public'
    assets = public / 'game-assets'
    player, dest = assets / 'Player', public / 'munew-gear'
    if any(p.is_symlink() for p in (public, assets, player, dest)):
        raise ValueError('Refusing a redirected equipment directory')
    dest.mkdir(parents=True, exist_ok=True)
    groups = defaultdict(dict)
    for path in sorted(player.glob('*.glb')):
        match = NAME.fullmatch(path.name)
        if match and not path.is_symlink() and path.is_file():
            prefix, slot, family, number = match.groups()
            groups[prefix + family, number][SLOTS.index(slot)] = path

    indexes = defaultdict(dict)
    active, original, total = {}, 0, 0
    for (family, number), paths in groups.items():
        if len(paths) < 3:
            continue
        result = build_group(paths)
        if not result:
            continue
        data, size, costs = result
        key = digest(data)[:32]
        publish(dest / (key + '.bin'), data)
        active[key + '.bin'] = 1
        indexes[family][number] = [key, size, len(data), costs]
        total += len(data)
        original += sum(costs)

    state = Path(client) / '.git/munew-gear.json'
    old = read_index(state)
    for name in old:
        if re.fullmatch(r'(?:CW_|HDK_)?(?:Class|Male|ElfC?|Monk)\.json', name):
            indexes.setdefault(name[:-5], {})
    for family, index in indexes.items():
        data = json.dumps(index, separators=(',', ':')).encode()
        name = family + '.json'
        publish(dest / name, data)
        active[name] = 1
        total += len(data)
    if state.parent.is_dir():
        publish(state, json.dumps(active, sort_keys=True).encode())
        for name in old.keys() - active.keys():
            if re.fullmatch(r'[a-f0-9]{32}\.bin', name):
                path = dest / name
                if not path.is_symlink() and path.is_file() and digest(path.read_bytes())[:32] == name[:32]:
                    path.unlink()
    count = sum(map(len, indexes.values()))
    print(f'Equipment: {count} sets, full sets gzip {original} -> {total} bytes including indexes')

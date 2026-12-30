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


def split_header(header):
    """Expose repeated rig, accessor and animation JSON without rewriting a byte."""
    # These are split hints for the S6 exporter, not a JSON parser. An absent
    # marker or an unexpected ordering can only change compression efficiency.
    markers = (b'{"type":"VEC', b'{"name":"bone_0_', b'"skins":', b'"animations":',
               b'"samplers":[{"input":', b'"channels":', b'"scenes":')
    cuts = sorted({0, 20, len(header), *(header.find(key, 20) for key in markers)} - {-1})
    # Sort like sections together across slots before the binary payload.
    return [(i - len(cuts), 0, header[a:b]) for i, (a, b) in enumerate(zip(cuts, cuts[1:]))]


def vertices(data, stride, relative=False):
    """Index identical rows, then group corresponding byte ranges for gzip."""
    rows = {}
    indices = []
    for i in range(0, len(data), stride):
        row = data[i:i+stride]
        next_id = len(rows)
        index = rows.setdefault(row, next_id)
        # Zero introduces a row. Repeated rows tend to be nearby, even on
        # meshes with thousands of distinct vertices.
        indices.append(next_id - index if relative else index)
    width = 1 if len(rows) <= (255 if relative else 256) else 2
    if len(rows) * stride + len(indices) * width >= len(data):
        return len(data), data
    packed = bytearray(struct.pack(f'<{len(indices)}{"B" if width == 1 else "H"}', *indices))
    if relative and width == 2:
        packed = packed[::2] + packed[1::2]
    # Group normal padding with the following attributes on S6 meshes.
    # Cuts are byte ranges only, so arbitrary layouts also round-trip.
    tail = 23 if relative else 24
    for a, b in ((0, 12), (12, 16), (16, tail), (tail, stride)):
        packed.extend(b''.join(row[a:b] for row in rows))
    spec = [len(data), stride, len(rows)]
    if relative:
        spec.append(1)
    return spec, packed


def encode(files, blocks, indexed, relative=False):
    layout, payload = [], bytearray()
    for _, stride, data in blocks:
        spec, encoded = vertices(data, stride, relative) if indexed and stride else (len(data), data)
        layout.append(spec)
        payload.extend(encoded)
    header = json.dumps([layout, files], separators=(',', ':')).encode()
    raw = LENGTH.pack(len(header)) + header + payload
    if len(raw) <= LIMIT:
        return compress(raw), len(raw)


def candidates(originals, relative):
    blocks, recipes = {}, {}
    for name, (size, sha, pieces) in originals.items():
        if relative:
            pieces = split_header(pieces[0][2]) + pieces[1:]
        if len(pieces) > 128:
            return
        recipes[name] = size, sha, pieces
        blocks.update(dict.fromkeys(pieces))
    if len(blocks) > 256:
        return
    ordered = sorted(blocks, key=lambda p: p[0])
    ids = {block: i for i, block in enumerate(ordered)}
    files = {name: [size, sha, [ids[p] for p in pieces]]
             for name, (size, sha, pieces) in recipes.items()}
    if not relative:
        yield encode(files, ordered, False)
    yield encode(files, ordered, True, relative)


def build_group(paths):
    if sum(p.stat().st_size for p in paths.values()) > LIMIT:
        return
    costs = [0] * len(SLOTS)
    originals = {}
    for slot, path in sorted(paths.items()):
        raw = path.read_bytes()
        pieces = sections(raw)
        if not pieces:
            return
        costs[slot] = len(compress(raw))
        originals[path.name] = (len(raw), digest(raw), pieces)
    # Always include both old layouts. A new layout must beat their gzip cost.
    choices = [trial for relative in (False, True) for trial in candidates(originals, relative) if trial]
    if choices:
        data, size = min(choices, key=lambda choice: len(choice[0]))
        if len(data) + 512 < sum(costs):
            # Report only complete WebP blocks present in a published pack.
            images = {digest(block)[:32] for _, _, pieces in originals.values()
                      for kind, _, block in pieces if kind == 3 and 2048 <= len(block) <= 256 * 1024
                      and block[:4] == b'RIFF' and block[8:12] == b'WEBP'
                      and block[12:16] in (b'VP8 ', b'VP8L', b'VP8X')
                      and LENGTH.unpack_from(block, 16)[0] <= len(block) - 20
                      and LENGTH.unpack_from(block, 4)[0] == len(block) - 8}
            return data, size, costs, images


def pack_gear(client, *, isolated=False, exclude=frozenset()):
    public = Path(client) / 'public'
    assets = public / 'game-assets'
    player, dest = assets / 'Player', public / 'munew-gear'
    if any(p.is_symlink() for p in (public, assets, player, dest)):
        raise ValueError('Refusing a redirected equipment directory')
    dest.mkdir(parents=True, exist_ok=True)
    groups = defaultdict(dict)
    for path in sorted(player.glob('*.glb')):
        match = NAME.fullmatch(path.name)
        if match and path.relative_to(public).as_posix() not in exclude and not path.is_symlink() and path.is_file():
            prefix, slot, family, number = match.groups()
            if isolated:
                number += '/' + slot
            groups[prefix + family, number][SLOTS.index(slot)] = path

    indexes = defaultdict(dict)
    textures = set()
    active, original, total = {}, 0, 0
    for (family, number), paths in groups.items():
        if not isolated and len(paths) < 3:
            continue
        result = build_group(paths)
        if not result:
            continue
        data, size, costs, images = result
        textures.update(images)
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
    print(f'Equipment: {count} packs, gzip {original} -> {total} bytes including indexes')
    return textures

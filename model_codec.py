"""Lossless byte layout for interleaved GLB vertices, animation keys and skin bindings.

This is a transport transform. Never parse a vertex or key as a Python float.
Unrecognized layouts stay literal, including alignment and JSON spelling.
"""
import gzip
import json
import struct
import zlib

MAX_MODEL = 8 * 1024 * 1024
MAX_SPANS = 32768
MAX_ROWS = 262144
MAX_HEADER = 1024 * 1024
MAX_BINDINGS = 256
MAX_CHANNELS = 1024


def compact(value):
    return json.dumps(value, separators=(',', ':')).encode()


def binding_ranges(doc, meta):
    """Use a short signature only for an exact byte match of a standard mapping."""
    start = 0
    for skin in doc.get('skins', []):
        joints = skin.get('joints', [])
        if not joints or len(joints) > MAX_CHANNELS:
            continue
        first = joints[0]
        if type(first) is not int or not 0 <= first <= 65535:
            continue
        # A custom bind matrix or extra property keeps the original descriptor.
        pattern = compact(dict(skeleton=first, joints=list(range(first, first + len(joints)))))
        pos = meta.find(pattern, start)
        if pos >= 0:
            yield pos + 20, len(pattern), (-1, first, len(joints))
            start = pos + len(pattern)

    start = 0
    for clip in doc.get('animations', []):
        channels = clip.get('channels', [])
        if not 1 <= len(channels) <= MAX_CHANNELS:
            continue
        signature, records = [], []
        for i, c in enumerate(channels):
            target = c['target']
            node, path = target['node'], target['path']
            if (type(node) is not int or not 0 <= node <= 65535 or
                    path not in ('translation', 'rotation')):
                break
            signature.append(2 * node + (path == 'rotation'))
            records.append(dict(sampler=i, target=dict(node=node, path=path)))
        else:
            pattern = compact(records)
            pos = meta.find(pattern, start)
            if pos >= 0:
                yield pos + 20, len(pattern), tuple(signature)
                start = pos + len(pattern)


def data_ranges(doc, base, length):
    views = doc.get('bufferViews', [])
    images = {image.get('bufferView') for image in doc.get('images', [])}
    for i, view in enumerate(views):
        if view.get('buffer') != 0 or i in images:
            continue
        offset, size = view.get('byteOffset', 0), view['byteLength']
        stride = view.get('byteStride', 0)
        if (type(stride) is int and 12 <= stride <= 64 and size % stride == 0
                and size >= 128 and 0 <= offset <= length - size):
            yield base + offset, size, stride

    # Several channels can point at a single sampler. Count an accessor once.
    accessors = doc.get('accessors', [])
    tracks = set()
    for clip in doc.get('animations', []):
        for sampler in clip.get('samplers', []):
            tracks.add(sampler['input'])
            tracks.add(sampler['output'])
    for index in tracks:
        if type(index) is not int or index < 0:
            continue
        a = accessors[index]
        vi = a.get('bufferView')
        width = {'SCALAR': 4, 'VEC3': 12, 'VEC4': 16}.get(a['type'])
        if (not width or a.get('componentType') != 5126 or 'sparse' in a or
                type(vi) is not int or vi < 0 or vi in images):
            continue
        view = views[vi]
        if view.get('buffer') != 0 or 'byteStride' in view:
            continue
        offset = a.get('byteOffset', 0)
        if type(a['count']) is not int:
            continue
        size = a['count'] * width
        start = view.get('byteOffset', 0) + offset
        if 0 <= offset <= view['byteLength'] - size and 0 < size <= length - start and start >= 0:
            yield base + start, size, width


def inspect(raw):
    if not 28 <= len(raw) <= MAX_MODEL:
        return
    magic, version, size, n, kind = struct.unpack_from('<4sIII4s', raw)
    base = 28 + n
    if (magic != b'glTF' or version != 2 or size != len(raw) or kind != b'JSON'
            or n % 4 or base > size):
        return
    length, kind = struct.unpack_from('<I4s', raw, base - 8)
    if kind != b'BIN\0' or length + base != size:
        return
    try:
        meta = raw[20:20+n]
        doc = json.loads(meta)
        if len(doc.get('skins', [])) + len(doc.get('animations', [])) > MAX_BINDINGS:
            return
        selected = list(binding_ranges(doc, meta))
        selected.extend(data_ranges(doc, base, length))
        if not selected or len(selected) > MAX_SPANS:
            return
        spans = []
        for at, size, kind in sorted(selected, key=lambda x: x[0]):
            if type(at) is not int or type(size) is not int or size < 1:
                return
            if spans:
                last, prev, k = spans[-1]
                if last + prev > at:
                    return
                if last + prev == at and k == kind and isinstance(kind, int):
                    spans[-1] = (last, prev + size, kind)
                    continue
            spans.append((at, size, kind))
        return spans
    except (AttributeError, IndexError, KeyError, TypeError, ValueError, OverflowError, RecursionError):
        return


def planes(data, width):
    return b''.join(data[i::width] for i in range(width))


def word_planes(data, width):
    words = memoryview(data).cast('I')
    return b''.join(words[i::width//4].tobytes() for i in range(width//4))


def dictionary(rows):
    """Zero introduces a new record. Repeats count back from the latest one."""
    records = {}
    indices = []
    for row in rows:
        before = len(records)
        indices.append(before - records.setdefault(row, before))
    if len(records) == len(indices) or len(records) > 65535:
        return
    ids = (bytes(indices) if len(records) <= 255
           else planes(struct.pack(f'<{len(indices)}H', *indices), 2))
    return records, ids


def table(data, width, *, alternatives=False):
    count = len(data) // width
    if count > MAX_ROWS:
        return

    # Position components tend to compress well as words, rotations as
    # individual byte planes. Use gzip to decide, including the index cost.
    def choices(rows, unique=0, ids=b''):
        yield (width, count, unique, width), ids + rows
        yield (width, count, unique, 1), ids + planes(rows, width)
        if width > 4 and width % 4 == 0:
            yield (width, count, unique, 4), ids + word_planes(rows, width)

    def cost(pair):
        return len(gzip.compress(pair[1], compresslevel=3, mtime=0))

    options = list(choices(data))
    indexed = dictionary(data[at:at+width] for at in range(0, len(data), width))
    if indexed:
        records, ids = indexed
        options.extend(choices(b''.join(records), len(records), ids))
    original = min(options, key=cost)
    if not alternatives:
        return original

    # Positions repeat at UV seams and hard edges even when the rest of a
    # vertex differs. The first 12 bytes are opaque, including signed zero.
    if indexed and width in (24, 28, 32, 36):
        positions = dictionary(row[:12] for row in records)
        if positions:
            coords, refs = positions
            head = ids + refs
            data = b''.join(coords)
            tail = word_planes(b''.join(row[12:] for row in records), width - 12)
            layout = width, count, len(records)
            best = min(original,
                       ((*layout, 4, len(coords)), head + word_planes(data, 12) + tail),
                       ((*layout, 1, len(coords)), head + planes(data, 12) + tail),
                       key=cost)
            return original, best
    return original, original


def pack_stream(raw):
    """Keep standard gzip, but test smaller Deflate blocks on mixed model data."""
    baseline = gzip.compress(raw, compresslevel=9, mtime=0)
    if len(baseline) < 4096:
        return baseline
    # Packing changes between index planes, attributes and image bytes.
    # A smaller token buffer lets each block adapt to those changes earlier.
    trial = zlib.compressobj(9, zlib.DEFLATED, 31, memLevel=5)
    alternative = trial.compress(raw) + trial.flush()
    threshold = max(128, (len(baseline) + 99) // 100)
    return alternative if len(baseline) - len(alternative) >= threshold else baseline


def encode(raw, spans, *, versioned=False):
    """Opt in to position dictionaries only when the caller can mark the format."""
    if not spans:
        return
    groups, bindings = {}, {}
    ranges, literals = [], bytearray()
    pos = 0
    for at, size, kind in spans:
        if isinstance(kind, int):
            index, data = groups.setdefault(kind, (len(groups), bytearray()))
            data.extend(raw[at:at+size])
        else:
            index = -1 - bindings.setdefault(kind, len(bindings))
        ranges.append((at - pos, size, index))
        literals.extend(raw[pos:at])
        pos = at + size
    if len(bindings) > MAX_BINDINGS:
        return
    literals.extend(raw[pos:])
    tables = []
    for width, (_, data) in groups.items():
        result = table(bytes(data), width, alternatives=versioned)
        if not result:
            return
        tables.append(result if versioned else (result, result))

    def pack(choice):
        layouts = [pair[choice][0] for pair in tables]
        meta = compact([layouts, list(bindings), ranges])
        if len(meta) > MAX_HEADER:
            return
        body = bytearray(struct.pack('<I', len(meta)) + meta)
        for pair in tables:
            body.extend(pair[choice][1])
        body.extend(literals)
        if len(body) <= MAX_MODEL:
            # Preserve existing URLs for unchanged layouts.
            data = pack_stream(body) if choice else gzip.compress(body, compresslevel=9, mtime=0)
            return data, len(body)

    original = pack(0)
    if not versioned:
        return original
    # Keep the old content-addressed URL for marginal savings. Compare
    # complete gzip streams, including layouts, image gaps and literal data.
    if any(len(new[0]) == 5 for _, new in tables):
        candidate = pack(1)
        if candidate:
            before = len(original[0]) if original else 0
            if not original or before - len(candidate[0]) >= max(128, (before + 99) // 100):
                return candidate[0], candidate[1], True
    if original:
        return original[0], original[1], False

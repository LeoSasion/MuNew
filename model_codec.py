"""Lossless byte layout for interleaved GLB vertices, animation keys and skin bindings.

This is a transport transform. Never parse a vertex or key as a Python float.
Unrecognized layouts stay literal, including alignment and JSON spelling.
"""
import gzip
import json
import struct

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


def table(data, width):
    """Zero introduces a new record. Repeats count back from the latest one."""
    count = len(data) // width
    if count > MAX_ROWS:
        return
    records = {}
    indices = []
    for at in range(0, len(data), width):
        row = data[at:at+width]
        index = records.get(row)
        if index is None:
            records[row] = len(records)
            indices.append(0)
        else:
            indices.append(len(records) - index)

    # Position components tend to compress well as words, rotations as
    # individual byte planes. Use gzip to decide, including the index cost.
    def choices(rows, unique=0, ids=b''):
        yield (width, count, unique, width), ids + rows
        yield (width, count, unique, 1), ids + planes(rows, width)
        if width > 4 and width % 4 == 0:
            words = memoryview(rows).cast('I')
            yield (width, count, unique, 4), ids + b''.join(
                words[i::width//4].tobytes() for i in range(width//4))

    options = list(choices(data))
    unique = len(records)
    if unique < count and unique <= 65535:
        ids = bytes(indices) if unique <= 255 else planes(struct.pack(f'<{count}H', *indices), 2)
        options.extend(choices(b''.join(records), unique, ids))
    return min(options, key=lambda pair: len(gzip.compress(pair[1], compresslevel=3, mtime=0)))


def encode(raw, spans):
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
    layouts, rows = [], bytearray()
    for width, (_, data) in groups.items():
        result = table(bytes(data), width)
        if not result:
            return
        layout, packed = result
        layouts.append(layout)
        rows.extend(packed)
    meta = compact([layouts, list(bindings), ranges])
    if len(meta) > MAX_HEADER:
        return
    result = struct.pack('<I', len(meta)) + meta + rows + literals
    if len(result) <= MAX_MODEL:
        return gzip.compress(result, compresslevel=9, mtime=0), len(result)

"""Lossless byte layout for interleaved GLB vertices, animation keys and skin bindings.

This is a transport transform. Never parse a vertex or key as a Python float.
Unrecognized layouts stay literal, including alignment and JSON spelling.
"""
import gzip
from itertools import chain
import json
import re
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


def binary_offset(raw):
    """Only the two-chunk GLB layout can be repacked without moving unknown data."""
    if len(raw) < 28:
        return
    magic, version, size, n, kind = struct.unpack_from('<4sIII4s', raw)
    base = 28 + n
    if (magic == b'glTF' and version == 2 and size == len(raw) and kind == b'JSON'
            and n % 4 == 0 and base <= size
            and struct.unpack_from('<I4s', raw, base - 8) == (size - base, b'BIN\0')):
        return base


def document(raw):
    base = binary_offset(raw)
    try:
        if base:
            return json.loads(raw[20:base-8]), base
    except (TypeError, ValueError, OverflowError, RecursionError):
        return


def inspect(raw, parsed=None):
    if len(raw) > MAX_MODEL:
        return
    parsed = parsed or document(raw)
    if not parsed:
        return
    doc, base = parsed
    try:
        if len(doc.get('skins', [])) + len(doc.get('animations', [])) > MAX_BINDINGS:
            return
        selected = list(binding_ranges(doc, raw[20:base-8]))
        selected.extend(data_ranges(doc, base, len(raw) - base))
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


def dictionary(rows, relative=True):
    """Relative ids reserve zero for insertion. Legacy gear uses absolute ids."""
    records, indices = {}, []
    for row in rows:
        before = len(records)
        index = records.setdefault(row, before)
        indices.append(before - index if relative else index)
    if len(records) == len(indices) or len(records) > 65535:
        return
    if len(records) <= (255 if relative else 256):
        return records, bytes(indices)
    ids = struct.pack(f'<{len(indices)}H', *indices)
    return records, planes(ids, 2) if relative else ids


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

    # Score each layout once, retaining only the current winner. Break
    # ties in generation order so identical builds keep their content URLs.
    def scored(pair):
        return len(gzip.compress(pair[1], compresslevel=3, mtime=0)), pair

    options = choices(data)
    indexed = dictionary(data[at:at+width] for at in range(0, len(data), width))
    if indexed:
        records, ids = indexed
        options = chain(options, choices(b''.join(records), len(records), ids))
    cost, original = min(map(scored, options), key=lambda score: score[0])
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
            _, best = min((cost, original),
                          scored(((*layout, 4, len(coords)), head + word_planes(data, 12) + tail)),
                          scored(((*layout, 1, len(coords)), head + planes(data, 12) + tail)),
                          key=lambda score: score[0])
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


# Exact decimal spellings and field order are part of the GLB. Other forms
# remain literals. These two predictors never convert a key or a time value.
_ACCESSOR = re.compile(
    rb'\{"name":"anim_(0|[1-9]\d{0,4})_bone_(0|[1-9]\d{0,4})_([TR])","type":"VEC([34])",'
    rb'"componentType":5126,"count":([1-9]\d{0,5}),"bufferView":(0|[1-9]\d{0,4}),'
    rb'"byteOffset":(0|[1-9]\d{0,6})\}')
_SAMPLER = re.compile(
    rb'\{"input":(0|[1-9]\d{0,4}),"output":(0|[1-9]\d{0,4}),"interpolation":"LINEAR"\}')


def prediction_ranges(raw):
    """Predict consecutive track offsets and delta-code linear sampler references."""
    if len(raw) < 28 or raw[:4] != b'glTF':
        return
    end = 20 + struct.unpack_from('<I', raw, 12)[0]
    if end + 8 > len(raw) or raw[16:20] != b'JSON':
        return

    # A group starts whenever the descriptor changes or an offset, separator
    # or output width cannot be predicted exactly from its predecessor.
    codes = []
    for match in _ACCESSOR.finditer(raw, 20, end):
        clip, bone, kind, width, count, view, offset = match.groups()
        clip, bone, count, view, offset = map(int, (clip, bone, count, view, offset))
        rotation = kind == b'R'
        if (max(clip, bone, view) > 65535 or count > MAX_ROWS or offset > MAX_MODEL or
                width != (b'4' if rotation else b'3')):
            continue
        group = clip, view, count
        if codes and (group != previous or offset != expected or len(codes) == MAX_CHANNELS or
                      match.start() != stop + 1 or raw[stop] != ord(',')):
            yield start, stop - start, (-2, *previous, first, *codes)
            codes = []
        if not codes:
            previous, first, start = group, offset, match.start()
        codes.append(2 * bone + rotation)
        expected, stop = offset + count * (16 if rotation else 12), match.end()
    if codes:
        yield start, stop - start, (-2, *previous, first, *codes)

    deltas = []
    for match in _SAMPLER.finditer(raw, 20, end):
        source, target = map(int, match.groups())
        if max(source, target) > 65535:
            continue
        if deltas and (source != origin or len(deltas) == MAX_CHANNELS or
                       match.start() != stop + 1 or raw[stop] != ord(',')):
            yield start, stop - start, (-3, origin, *deltas)
            deltas = []
        if not deltas:
            origin = last = source
            start = match.start()
        deltas.append(target - last)
        last, stop = target, match.end()
    if deltas:
        yield start, stop - start, (-3, origin, *deltas)


def _groups(raw, spans):
    raw = memoryview(raw)
    groups = {}
    for at, size, kind in spans:
        if isinstance(kind, int):
            _, data = groups.setdefault(kind, (len(groups), bytearray()))
            data.extend(raw[at:at+size])
    return groups


def _assemble(raw, parts, groups, tables):
    """Serialize both trials and replays with the same range and binding order."""
    raw = memoryview(raw)
    bindings, ranges, literals = {}, [], bytearray()
    pos = 0
    for at, size, kind in parts:
        if at < pos:
            return
        if isinstance(kind, int):
            index = groups[kind][0]
        else:
            index = -1 - bindings.setdefault(kind, len(bindings))
        ranges.append((at - pos, size, index))
        literals.extend(raw[pos:at])
        pos = at + size
    if len(bindings) > MAX_BINDINGS:
        return
    literals.extend(raw[pos:])
    meta = compact([[layout for layout, _ in tables], list(bindings), ranges])
    if len(meta) > MAX_HEADER:
        return
    body = bytearray(struct.pack('<I', len(meta)) + meta)
    for _, data in tables:
        body.extend(data)
    body.extend(literals)
    if len(body) <= MAX_MODEL:
        return body


def _replay_table(data, width, layout):
    # All loops and allocations derive from the inspected GLB, not the hint.
    count = len(data) // width
    if (not isinstance(layout, list) or len(layout) not in (4, 5)
            or any(type(x) is not int for x in layout) or count > MAX_ROWS
            or layout[:2] != [width, count]):
        raise ValueError('Invalid model table layout')
    unique, unit = layout[2:4]
    ids = b''
    if unique:
        if not 0 < unique < count or unique > 65535:
            raise ValueError('Invalid model dictionary size')
        indexed = dictionary(data[i:i+width] for i in range(0, len(data), width))
        if not indexed or len(indexed[0]) != unique:
            raise ValueError('Model dictionary mismatch')
        rows, ids = indexed
        if len(layout) == 5:
            if width not in (24, 28, 32, 36) or unit not in (1, 4):
                raise ValueError('Invalid position layout')
            positions = dictionary(row[:12] for row in rows)
            if not positions or len(positions[0]) != layout[4]:
                raise ValueError('Position dictionary mismatch')
            coords, refs = positions
            reorder = planes if unit == 1 else word_planes
            tail = word_planes(b''.join(row[12:] for row in rows), width - 12)
            return ids + refs + reorder(b''.join(coords), 12) + tail
        data = b''.join(rows)
    elif len(layout) == 5:
        raise ValueError('Missing position dictionary')
    if unit == width:
        return ids + data
    if unit == 1:
        return ids + planes(data, width)
    if unit == 4 and width % 4 == 0:
        return ids + word_planes(data, width)
    raise ValueError('Invalid model table unit')


def replay(raw, layouts, predictive):
    """Recreate an encoded body from the masked GLB without compression trials."""
    if (not isinstance(raw, (bytes, bytearray)) or not isinstance(layouts, list)
            or type(predictive) is not bool):
        raise ValueError('Invalid model replay input')
    spans = inspect(raw)
    if not spans:
        raise ValueError('Missing model spans')
    groups = _groups(raw, spans)
    if len(layouts) != len(groups):
        raise ValueError('Invalid model table count')
    if predictive:
        extra = list(prediction_ranges(raw))
        if not extra or len(spans) + len(extra) > MAX_SPANS:
            raise ValueError('Invalid model prediction ranges')
        spans = sorted([*spans, *extra], key=lambda row: row[0])
    tables = [(layout, _replay_table(bytes(data), width, layout))
              for (width, (_, data)), layout in zip(groups.items(), layouts)]
    body = _assemble(raw, spans, groups, tables)
    if body is None:
        raise ValueError('Invalid model body')
    return bytes(body)


def encode(raw, spans, *, versioned=False, predictive=False):
    """The optional third result is False, True (XYZ dictionary) or 'pred'."""
    if not spans:
        return
    versioned = versioned or predictive
    groups = _groups(raw, spans)
    tables = []
    for width, (_, data) in groups.items():
        result = table(bytes(data), width, alternatives=versioned)
        if not result:
            return
        tables.append(result if versioned else (result, result))

    def pack(choice, parts=spans):
        body = _assemble(raw, parts, groups, [pair[choice] for pair in tables])
        if body is not None:
            if choice or parts is not spans:
                data = pack_stream(body)
            else:
                data = gzip.compress(body, compresslevel=9, mtime=0)
            return data, len(body)

    best = pack(0)
    if not versioned:
        return best

    # Preserve existing content addresses on marginal gains. Compare entire
    # gzip streams, including the additional signatures and literal gaps.
    def improves(candidate):
        if not candidate or not best:
            return bool(candidate)
        before = len(best[0])
        return before - len(candidate[0]) >= max(128, (before + 99) // 100)

    flag = False
    if any(len(new[0]) == 5 for _, new in tables):
        candidate = pack(1)
        if improves(candidate):
            best, flag = candidate, True
    if predictive:
        extra = list(prediction_ranges(raw))
        if extra and len(extra) + len(spans) <= MAX_SPANS:
            parts = sorted([*spans, *extra], key=lambda row: row[0])
            candidate = pack(int(flag), parts)
            if improves(candidate):
                return candidate[0], candidate[1], 'pred'
    if best:
        return best[0], best[1], flag

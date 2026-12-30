"""Recreate verified munew-models gzip bodies from GLBs in the same release.

Only the packer reads the optional client catalogs. A release stores the
winning layouts and compression settings, never a request to rerun a search.
Every rebuilt file must match its original size and full SHA-256.
"""
import base64
from collections import defaultdict
import hashlib
import gzip
import io
import json
from pathlib import Path
import re
import struct
import zlib

import model_codec

OP = -3
MAX_CATALOG = 1024 * 1024
MAX_BODY = model_codec.MAX_MODEL
MAX_BUNDLE = 256 * 1024
MAX_MEMBERS = 6
MAX_PARTS = 64
BODY = re.compile(r'munew-models/([0-9a-f]{32})\.bin')
SOURCE = re.compile(r'game-assets/(?:Object[0-9]+|Monster|NPC|Item|Effect|Skill|Logo)/(?:[\w-]+/)?[^/?#%\\]+\.glb')
GZIP_HEADER = b'\x1f\x8b\x08\x00\x00\x00\x00\x00\x02'
INVALID = (ValueError, IndexError, KeyError, TypeError, OverflowError, RecursionError,
           OSError, EOFError, zlib.error, struct.error)


def check(condition):
    if not condition:
        raise ValueError('Invalid model reconstruction')


def inflate(data, limit):
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as src:
        raw = src.read(limit + 1)
    check(len(raw) <= limit)
    return raw


def catalog(data):
    entries = json.loads(data)
    if isinstance(entries, dict) and isinstance(entries.get('gzip'), str):
        raw = inflate(base64.b64decode(entries['gzip'], validate=True), MAX_CATALOG)
        check(len(raw) == entries.get('size'))
        entries = json.loads(raw)
    check(isinstance(entries, dict))
    return entries


def _payload(mode, layouts, members, read):
    bundle = mode == 'bundle'
    check(mode in ('glb', 'tables', 'pred', 'bundle') and isinstance(layouts, list))
    check(isinstance(members, list) and 1 <= len(members) <= (MAX_MEMBERS if bundle else 1))
    check(not layouts or mode in ('tables', 'pred'))
    remaining = MAX_BUNDLE if bundle else MAX_BODY
    payload, inline = bytearray(), {}
    for member in members:
        check(isinstance(member, list) and len(member) == 3)
        name, size, slots = member
        check(isinstance(name, str) and SOURCE.fullmatch(name) and type(size) is int and 28 <= size <= remaining)
        remaining -= size
        check(isinstance(slots, list) and len(slots) <= MAX_PARTS)
        raw = read(name, size)
        check(len(raw) == size and raw[:4] == b'glTF')
        pos = 0
        for slot in slots:
            check(isinstance(slot, list) and len(slot) in (2, 3) and all(type(n) is int for n in slot))
            start, length = slot[:2]
            check(pos <= start and length > 0 and start + length <= size)
            payload.extend(raw[pos:start])
            pos = start + length
            if not bundle:
                payload.extend(bytes(length))
            if len(slot) == 3:
                offset = slot[2]
                check(bundle and 0 <= offset <= MAX_BUNDLE - length)
                part = raw[start:pos]
                check(inline.setdefault(offset, part) == part)
        payload.extend(raw[pos:])
    # Bundle members omit every shared slot. Inline views follow all members
    # in output-offset order, with repeated references producing one copy.
    for offset, part in sorted(inline.items()):
        check(offset == len(payload))
        payload.extend(part)
    if mode in ('tables', 'pred'):
        return model_codec.replay(bytes(payload), layouts, mode == 'pred')
    return payload


def _gzip(raw, memory, os_byte):
    compressor = zlib.compressobj(9, zlib.DEFLATED, -15, memLevel=memory)
    return (GZIP_HEADER + bytes([os_byte]) + compressor.compress(raw) + compressor.flush()
            + struct.pack('<II', zlib.crc32(raw), len(raw)))


def rebuild(name, size, sha, spec, read):
    """The reader can only access previous, verified originals of the exact size."""
    match = BODY.fullmatch(name)
    check(match and isinstance(sha, str) and sha.startswith(match[1])
          and type(size) is int and 18 <= size <= MAX_BODY)
    check(isinstance(spec, list) and len(spec) == 5)
    memory, os_byte, mode, layouts, members = spec
    check(type(memory) is int and memory in (5, 8) and type(os_byte) is int and 0 <= os_byte <= 255)
    data = _gzip(_payload(mode, layouts, members, read), memory, os_byte)
    if len(data) != size or hashlib.sha256(data).hexdigest() != sha:
        raise ValueError(f'Cannot reproduce {name} exactly. Check source files and zlib compatibility.')
    return data


def _member(model, entry, files):
    check(isinstance(entry, list) and len(entry) == 4 and SOURCE.fullmatch(model))
    sha, body, size, parts = entry
    check(files.get(model) == (size, sha) and type(size) is int and 28 <= size <= MAX_BODY)
    check(isinstance(parts, list) and len(parts) <= MAX_PARTS)
    slots = []
    for part in parts:
        check(isinstance(part, list) and len(part) in (3, 5))
        slots.append(part[:2] if isinstance(part[2], str) else part[:3])
    if isinstance(body, str):
        key, mode, offset = body, 'glb', 0
    else:
        check(isinstance(body, list) and 2 <= len(body) <= 4)
        key, offset = body[0], 0
        if len(body) >= 3 and type(body[2]) is int:
            mode, offset = 'bundle', body[1]
            check(type(offset) is int and 0 <= offset < MAX_BUNDLE)
        else:
            check(len(body) == 2 or (len(body) == 3 and body[2] in ('xyz', 'pred')))
            mode = 'pred' if body[-1] == 'pred' else 'tables'
    check(isinstance(key, str) and re.fullmatch(r'[a-f0-9]{32}', key))
    return 'munew-models/' + key + '.bin', mode, offset, [model, size, slots]


def _groups(root, files, wanted):
    groups = defaultdict(dict)
    for path, (size, _) in files.items():
        if not (re.fullmatch(r'munew-models/\w+\.json', path) and size <= MAX_CATALOG):
            continue
        try:
            entries = catalog((root / path).read_bytes())
        except INVALID:
            continue
        for filename, entry in entries.items():
            model = 'game-assets/' + Path(path).stem + '/' + filename
            try:
                name, mode, offset, member = _member(model, entry, files)
            except INVALID:
                continue
            if name in wanted and len(groups[name]) < MAX_MEMBERS:
                # A body shared across maps needs only the unedited source.
                groups[name].setdefault(offset, (mode, member))
    return groups


def _spec(data, group, read):
    check(data.startswith(GZIP_HEADER))
    mode = group[0][0]
    members = [member for _, (kind, member) in sorted(group.items()) if kind == mode]
    layouts = []
    if mode in ('tables', 'pred'):
        decoded = inflate(data, MAX_BODY)
        length, = struct.unpack_from('<I', decoded)
        check(0 < length <= model_codec.MAX_HEADER)
        layouts = json.loads(decoded[4:4+length])[0]
    payload = _payload(mode, layouts, members, read)
    for memory in (8, 5):
        if _gzip(payload, memory, data[9]) == data:
            return [memory, data[9], mode, layouts, members]


def apply_replays(root, files, rows, *, budget=None):
    """Replace only whole, reproducible model bodies. Never reorder dependencies."""
    # Some unusual builds also use a .bin as a source for a duplicate.
    # Leave those physical; the new rows can then go after all original GLBs.
    used = {r[3] for r in rows if len(r) == 5 and isinstance(r[3], str)}
    candidates = {r[0] for r in rows if len(r) == 3 and BODY.fullmatch(r[0])
                  and r[0] not in used and 256 <= r[1] <= MAX_BODY and r[2].startswith(Path(r[0]).stem)}
    if not candidates:
        return False
    groups = _groups(root, files, candidates)

    def read(name, size):
        check(name in files and files[name][0] == size)
        with (root / name).open('rb') as src:
            raw = src.read(size + 1)
        check(len(raw) == size and hashlib.sha256(raw).hexdigest() == files[name][1])
        return raw

    moved = []
    for row in rows:
        name, size, sha = row[:3]
        if name not in groups or (budget is not None and size > budget):
            continue
        try:
            spec = _spec(read(name, size), groups[name], read)
            if not spec or 10 * (len(model_codec.compact(spec)) + 128) > 9 * size:
                continue
        except INVALID:
            continue  # Unsupported, stale or inconsistent hint: keep the original.
        if budget is not None:
            budget -= size
        moved.append([name, size, sha, spec, OP])
    if not moved:
        return False
    names = {row[0] for row in moved}
    rows[:] = [r for r in rows if r[0] not in names] + moved
    return True

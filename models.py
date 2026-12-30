"""Optional, lossless model cache for local S6 models."""
import base64
from collections import Counter, defaultdict
import gzip
import hashlib
import json
from pathlib import Path
import re
import struct
import sys
import zlib
from typing import NamedTuple, Union

import model_codec
from art import publish, read_index

# Keep small textures inline: a separate request can cost more than it saves.
MIN_TEXTURE = 2048
SMALL_GATE = 1024  # One extra URL needs to amortize headers and per-model metadata.
MAX_MODEL = model_codec.MAX_MODEL
SCENE = re.compile(r'Object[0-9]+|Monster|NPC')
CORE = {'Item', 'Skill', 'Effect', 'Logo'}
MAX_IMAGES = 64
MAX_BUNDLE = 256 * 1024
MAX_EXTRA = 8 * 1024
MAX_MEMBERS = 6
TRIAL_LIMIT = MAX_EXTRA + 2048  # Allow some room for gzip to reuse shared headers.
CHUNK = re.compile(r"[0-9a-f]{32}\.(?:bin|img)")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def glb_ranges(raw, *, textures_only=True, minimum=MIN_TEXTURE):
    """Validate absolute, non-overlapping BIN ranges without rewriting glTF."""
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
        views = doc.get('bufferViews', [])
        if textures_only:
            ids = []
            for image in doc.get('images', []):
                view_id = image.get('bufferView')
                if view_id is None:
                    continue
                if type(view_id) is not int or view_id < 0:
                    return []
                ids.append(view_id)
        else:
            ids = range(len(views))
        for view_id in ids:
            view = views[view_id]
            offset, count = view.get('byteOffset', 0), view['byteLength']
            if (view.get('buffer') != 0 or type(offset) is not int or type(count) is not int
                    or offset < 0 or count < 1 or offset + count > binary):
                return []
            if count >= minimum:
                regions.add((start + offset, count))
            if len(regions) > (MAX_IMAGES if textures_only else 1024):
                return []
    except (ValueError, IndexError, KeyError, TypeError, AttributeError, RecursionError):
        return []
    result = []
    for offset, count in sorted(regions):
        if offset < start:
            return []
        start = offset + count
        result.append((offset, count))
    return result


def images(raw, minimum=MIN_TEXTURE):
    """Only embedded images are eligible for separate HTTP requests."""
    return [(offset, count, digest(memoryview(raw)[offset:offset+count])[:32])
            for offset, count in glb_ranges(raw, minimum=minimum)]


class Recipe(NamedTuple):
    sha: str
    body: Union[str, list]  # key, [packed key, inflated size] or [bundle key, offset, total]
    size: int
    parts: list


class Candidate(NamedTuple):
    old: int
    data: bytes
    entry: Recipe
    overhead: int


def checked_model(path, sha):
    raw = path.read_bytes()
    if digest(raw) != sha:
        raise ValueError(f'Model changed during preparation: {path}')
    return raw


def bundle(paths, candidates, uses, common, *, views=None, refining=False):
    """Pack gaps between shared parts, keeping their original GLB offsets."""
    if len(paths) > MAX_MEMBERS or sum(candidates[p].entry.size for p in paths) > MAX_BUNDLE:
        return
    payload = bytearray()
    offsets = {}
    refs = Counter()
    parts = {}
    for path in paths:
        _, data, entry, _ = candidates[path]
        offsets[path] = len(payload)
        body = gzip.decompress(data)
        start = 0
        parts[path] = sorted(entry.parts + views[path]) if views else entry.parts
        if len(parts[path]) > MAX_IMAGES:
            return
        for at, n, key in parts[path]:
            if at < start or n < 1 or at + n > len(body):
                return
            payload += body[start:at]
            start = at + n
            refs[key] += 1
        payload += body[start:]

    # Existing inline slots also support exact binary views. Count the
    # shared copy towards the single-model cold-read budget below.
    local = {}
    first = candidates[paths[0]].entry
    raw = None
    if views:
        raw = checked_model(paths[0], first.sha)
        for at, n, key in views[paths[0]]:
            if key not in local:
                local[key] = len(payload)
                payload += raw[at:at+n]

    # A texture needed by every member and nowhere else can travel once
    # in the same response, without losing cross-map reuse or fetching extras.
    body_size = len(payload)
    for at, n, key in first.parts:
        if key in common and key not in local and refs[key] == uses[key]:
            if raw is None:
                raw = checked_model(paths[0], first.sha)
            local[key] = len(payload)
            payload += raw[at:at+n]

    data = model_codec.pack_stream(payload)
    body_cost = len(data) - (len(payload) - body_size)
    name = digest(data)[:32]
    entries = {}
    delta = body_cost
    for path in paths:
        _, single, (sha, _, size, _), overhead = candidates[path]
        if views and not refining:
            # Check the geometry codec for newly bundled models. A refinement
            # competes with its already selected group, so don't re-encode.
            source = raw if path == paths[0] else checked_model(path, sha)
            better = packed_model(path, source, candidates[path])
            if better:
                _, single, packed = better
                overhead = entry_cost(path, packed)
        if body_cost - len(single) > MAX_EXTRA:
            return
        slots = [(at, n, local.get(k, k)) for at, n, k in parts[path]]
        # The on-demand loader can skip a cold bundle that costs more than
        # this GLB's own gzip. Count each external image URL only once.
        images = {k: n for _, n, k in slots if isinstance(k, str)}
        extra = len(data) + sum(images.values()) - candidates[path].old
        if extra > MAX_EXTRA:
            return
        body = [name, offsets[path], len(payload)]
        if extra > 512:
            body.append(extra)
        entry = Recipe(sha, body, size, slots)
        entries[path] = entry
        delta += entry_cost(path, entry) - overhead - len(single)
    # For models previously outside the cache, leave room for the downloader index.
    if delta <= (0 if common else -128):
        return name, data, entries


def catalog_key(path):
    # Match the top-level S6 directory, even for two identically named
    # models in different shop or event subdirectories.
    if path.parent.parent.name in ('Item', 'Effect'):
        return path.parent.parent.name, path.parent.name + '/' + path.name
    return path.parent.name, path.name


def entry_cost(path, entry):
    return len(json.dumps({catalog_key(path)[1]: entry}, separators=(',', ':')))


def refine_bundle(paths, candidates, uses, common, best=None):
    """Pool repeated views beyond Deflate's 32 KiB window without another URL."""
    spans = {}
    shared = None
    for path in paths:
        candidate = candidates[path]
        raw = gzip.decompress(candidate.data)
        slots = {at for at, _, _ in candidate.entry.parts}
        # Validate all views, even the tiny ones we won't use. Skip the
        # placeholder ranges of images already shared via separate files.
        spans[path] = [(at, n, digest(raw[at:at+n]))
                       for at, n in glb_ranges(raw, textures_only=False, minimum=1)
                       if n >= 128 and at not in slots]
        keys = {k for _, _, k in spans[path]}
        shared = keys if shared is None else shared & keys
        if not shared:
            return best
    views = {p: [v for v in rows if v[2] in shared] for p, rows in spans.items()}
    if best and all(len(views[p]) + len(candidates[p].entry.parts) == len(best[2][p].parts)
                    for p in paths):
        return best
    result = bundle(paths, candidates, uses, common, views=views, refining=best is not None)
    if not result or not best:
        return result or best

    def cost(option):
        _, data, entries = option
        return len(data) + sum(entry_cost(p, e) for p, e in entries.items())

    return min(best, result, key=cost)


def small_bundles(related):
    """Test only groups sharing a small image, one bounded batch at a time."""
    for neighbors in related.values():
        for i in range(0, len(neighbors) - 1, MAX_MEMBERS):
            paths = neighbors[i:i+MAX_MEMBERS]
            if sum(p.stat().st_size for p in paths) > MAX_BUNDLE:
                continue
            candidates = {}
            for path in paths:
                raw = path.read_bytes()
                data = gzip.compress(raw, compresslevel=9, mtime=0)
                entry = Recipe(digest(raw), digest(data)[:32], len(raw), [])
                candidates[path] = Candidate(len(data), data, entry, 0)
            if len({c.entry.sha for c in candidates.values()}) != len(paths):
                continue
            result = refine_bundle(paths, candidates, {}, set())
            if result:
                yield sum(c.old for c in candidates.values()), result


def groups(candidates, uses):
    """Try small groups within a map, starting with matching texture sets."""
    keys = {}
    related = defaultdict(set)
    bodies = Counter(c.entry.body for c in candidates.values())
    for path, (_, data, entry, _) in candidates.items():
        # Already identical bodies share their content-addressed URL.
        if len(data) > TRIAL_LIMIT or entry.size > MAX_BUNDLE or bodies[entry.body] > 1:
            continue
        keys[path] = {key for _, _, key in entry.parts}
        for key in keys[path]:
            related[path.parent, key].add(path)

    used = set()
    for path in sorted(keys, key=lambda p: (len(keys[p]), p)):
        if path in used:
            continue
        neighbors = set().union(*(related[path.parent, k] for k in keys[path])) - used - {path}
        batch = [path]
        common = keys[path]
        best = None
        order = sorted(neighbors, key=lambda p: (keys[path] != keys[p], -len(keys[path] & keys[p]), p))
        for other in order:
            shared = common & keys[other]
            trial = batch + [other]
            if not shared or sum(candidates[p].entry.size for p in trial) > MAX_BUNDLE:
                continue
            sizes = [len(candidates[p].data) for p in trial]
            # Cheap estimate before trying gzip. Allow 2 KiB for shared headers.
            if sum(sizes) - min(sizes) > TRIAL_LIMIT:
                continue
            result = bundle(trial, candidates, uses, shared)
            if result:
                best, batch, common = result, trial, shared
                if len(batch) == MAX_MEMBERS:
                    break
        if best:
            used.update(batch)
            yield refine_bundle(batch, candidates, uses, common, best)

    # Do not steal members from viable small bundles or identical bodies.
    for key, data, entries in shared_views(candidates, uses, used, bodies):
        used.update(entries)
        yield key, data, entries

    for path, (_, data, entry, _) in candidates.items():
        if path not in used:
            yield entry.body, data, {path: entry}


def shared_views(candidates, uses, used, bodies):
    """Pair remaining models that share textures and a large binary view."""
    pending = {}
    for path, (_, data, entry, _) in candidates.items():
        if path in used or bodies[entry.body] > 1 or entry.size > MAX_BUNDLE:
            continue
        # Validate against all slots, including the smaller image views.
        body = gzip.decompress(data)
        slots = {at for at, _, _ in entry.parts}
        spans = [(at, n, digest(body[at:at+n]))
                 for at, n in glb_ranges(body, textures_only=False, minimum=1)
                 if n >= 4096 and at not in slots]
        if not spans:
            continue
        # Pair by largest remaining view instead of trying every pair.
        largest = max(spans, key=lambda span: span[1])[2]
        keys = frozenset(k for _, _, k in entry.parts)
        marker = path.parent, keys, largest
        if marker not in pending:
            pending[marker] = path, spans
            continue
        other, previous = pending.pop(marker)
        if candidates[other].entry.size + entry.size > MAX_BUNDLE:
            continue
        shared = {v for _, _, v in previous} & {v for _, _, v in spans}
        views = {other: [v for v in previous if v[2] in shared], path: [v for v in spans if v[2] in shared]}
        if any(len(v) + len(candidates[p].entry.parts) > MAX_IMAGES for p, v in views.items()):
            continue
        result = bundle((other, path), candidates, uses, keys, views=views)
        if result:
            yield refine_bundle((other, path), candidates, uses, keys, result)


def encode_catalog(entries):
    """Keep a single JSON URL on static hosts, including hosts without HTTP gzip."""
    raw = json.dumps(entries, separators=(',', ':')).encode()
    if not 1024 <= len(raw) <= 1024 * 1024:
        return raw
    data = base64.b64encode(gzip.compress(raw, compresslevel=9, mtime=0)).decode('ascii')
    packed = json.dumps({'size': len(raw), 'gzip': data}, separators=(',', ':')).encode()
    return min(raw, packed, key=len)


def packed_model(path, raw, previous=None):
    """Keep a transformed body only when it also pays for its catalog entry."""
    spans = model_codec.inspect(raw)
    if not spans:
        return
    # Preserve the existing texture slots and their exact offsets.
    body = gzip.decompress(previous.data) if previous else raw
    result = model_codec.encode(body, spans, versioned=True, predictive=True)
    if not result:
        return
    data, length, layout = result
    old = (len(previous.data) + previous.overhead if previous
           else len(gzip.compress(raw, compresslevel=9, mtime=0)))
    key = [digest(data)[:32], length]
    if layout:
        key.append('pred' if layout == 'pred' else 'xyz')
    entry = Recipe(digest(raw), key, len(raw), previous.entry.parts if previous else [])
    if len(data) + entry_cost(path, entry) + 128 < old:
        return old, data, entry


def image_sets(files):
    """The exact set of consumers, independent of texture order and padding."""
    owners = defaultdict(set)
    for path, regions in files:
        for _, _, key in regions:
            if isinstance(key, str):
                owners[key].add(path)
    groups = defaultdict(list)
    for key, paths in owners.items():
        groups[frozenset(paths)].append(key)
    return groups


def external_groups(sources):
    """Only split tiny images that share a request or pay off across maps."""
    sizes = {key: n for files in sources.values() for regions in files.values()
             for _, n, key in regions}
    eligible = set()
    for paths, keys in image_sets(item for files in sources.values() for item in files.items()).items():
        if len(paths) < 2:
            continue
        total = sum(sizes[k] for k in keys)
        if total >= MIN_TEXTURE or ((len(paths) - 1) * total > SMALL_GATE and
                                    len({p.parent for p in paths}) > 1):
            eligible.update(k for k in keys if total <= MAX_BUNDLE or sizes[k] >= MIN_TEXTURE)
    return eligible


def publish_images(dest, selected, chunks, gear_textures):
    """Recheck owners after pruning. No consumer can fetch another model's image."""
    groups = image_sets((p, e.parts) for p, e in selected.items())
    # A gear image already in memory cannot supply its neighbours in an atlas.
    # Keep the other images bundled, with no change to a models-only build.
    members = {}
    for keys in groups.values():
        other = sorted(k for k in keys if k not in gear_textures)
        for key in keys:
            members[key] = [key] if key in gear_textures else other
    emitted = {}
    for path, entry in selected.items():
        raw = checked_model(path, entry.sha)
        slices = {k: (at, n) for at, n, k in entry.parts if isinstance(k, str)}
        for key in slices:
            if key in emitted:
                continue
            keys = members[key]
            if sum(slices[k][1] for k in keys) > MAX_BUNDLE:
                keys = [key]
            data = b''.join(raw[at:at+n] for at, n in (slices[k] for k in keys))
            name = digest(data)[:32]
            publish(dest / (name + '.img'), data)
            chunks.add(name + '.img')
            offset = 0
            for k in keys:
                emitted[k] = (name, offset, len(data)) if len(keys) > 1 else (name,)
                offset += slices[k][1]
        entry.parts[:] = [(at, n, *emitted[k]) if isinstance(k, str) else (at, n, k)
                          for at, n, k in entry.parts]


def map_labels(path, raw):
    """Fingerprint a complete GLB with only the map digits in its labels masked."""
    match = re.fullmatch(r'Object([0-9]{1,4})', path.parent.name)
    if not match or len(raw) < 28:
        return
    magic, version, size, length, kind = struct.unpack_from('<4sIII4s', raw)
    if (magic != b'glTF' or version != 2 or size != len(raw) or kind != b'JSON'
            or length % 4 or length > model_codec.MAX_HEADER or length + 28 > size
            or struct.unpack_from('<I4s', raw, length + 20) != (size - length - 28, b'BIN\0')):
        return
    prefix = b'"name":"Object'
    digits = match[1].encode()
    label = prefix + digits + b'/'
    header = raw[20:20+length]
    if not 1 <= header.count(label) <= MAX_IMAGES:
        return
    offsets = tuple(m.start() + 20 + len(prefix) for m in re.finditer(label, header))
    # The binary chunk is included verbatim. Even a single changed vertex,
    # animation key, UV, padding byte or embedded pixel splits the group.
    masked = hashlib.sha256(header.replace(label, prefix + b'#' * len(digits) + b'/'))
    masked.update(memoryview(raw)[20+length:])
    return (masked.digest(), offsets), match[1]


def share_map_body(key, data, entries, labels, seen, edits):
    """Reuse only a whole, matching request. Never add files to a single map."""
    if not all(p in labels for p in entries):
        return key, data, entries
    paths = sorted(entries, key=lambda p: p.name)
    # Include all external references and inline slices. A bundle with a
    # different neighbour must not impose that neighbour on this map.
    signature = tuple((labels[p][0], tuple(entries[p].parts)) for p in paths)
    prior = seen.get(signature)
    if not prior:
        seen[signature] = key, len(data), [(p, entries[p]) for p in paths]
        return key, data, entries
    source_key, cost, sources = prior
    if key == source_key or cost > len(data) + 128:
        return key, data, entries
    changes, shared = {}, {}
    for path, (base, source) in zip(paths, sources):
        entry = entries[path]
        (_, offsets), target = labels[path]
        origin = labels[base][1]
        restored = bytearray(checked_model(base, source.sha))
        for at in offsets:
            restored[at:at+len(origin)] = target.encode()
        raw = checked_model(path, entry.sha)
        if restored != raw:
            return key, data, entries
        body = source.body
        if isinstance(body, list) and len(body) >= 3 and isinstance(body[2], int):
            # Both gzip lengths can change by a few bytes with the new
            # label. Preserve the original per-member cold download limit.
            images = {k: n for _, n, k in entry.parts if isinstance(k, str)}
            extra = cost + sum(images.values()) - len(gzip.compress(raw, compresslevel=9, mtime=0))
            if extra > MAX_EXTRA:
                return key, data, entries
            body = body[:3] + ([extra] if extra > 512 else [])
        if origin != target:
            changes[path] = [origin, target, offsets]
        shared[path] = entry._replace(body=body)
    if len(data) <= 128 + sum(len(json.dumps(edit)) for edit in changes.values()):
        return key, data, entries
    edits.update(changes)
    return source_key, None, shared


def model_files(folder):
    yield from sorted(folder.glob('*.glb'))
    if folder.name in ('Item', 'Effect'):
        for child in sorted(folder.iterdir()):
            if (not child.is_symlink() and child.is_dir() and
                    re.fullmatch(r'[A-Za-z0-9_-]+', child.name)):
                yield from sorted(child.glob('*.glb'))


def grouped_models(dest, folders, gear_textures):
    # Count across folders without keeping every map's GLBs in memory.
    sources = {}
    labels, seen, edits = {}, {}, {}
    small = defaultdict(list)
    paths = []
    for folder, files in folders.items():
        sources[folder] = {}
        for path in files:
            paths.append(path)
            raw = path.read_bytes()
            info = map_labels(path, raw)
            if info:
                labels[path] = info
            regions = images(raw, minimum=128)
            if regions:
                sources[folder][path] = regions

    eligible = external_groups(sources)

    manifests = {}
    # Allocate the cost of each image only among models that actually
    # reference it in the final cache. Remove unprofitable candidates until
    # stable: dropping one model can leave another paying for a whole image.
    candidates = {}
    for folder, files in sources.items():
        manifests[folder + '.json'] = {}
        for path, regions in files.items():
            shared = [(i, n, key) for i, n, key in regions if key in eligible]
            if not shared:
                # Retain local bundle candidates when no external request pays.
                _, n, key = max(regions, key=lambda r: r[1])
                if n < MIN_TEXTURE and path.stat().st_size <= MAX_BUNDLE // 2:
                    small[path.parent, key].append(path)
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
            entry = Recipe(digest(raw), digest(data)[:32], len(raw), shared)
            candidates[path] = Candidate(old, data, entry, entry_cost(path, entry))

    uses = Counter()
    while candidates:
        uses = Counter(key for c in candidates.values() for _, _, key in c.entry.parts)
        rejected = [path for path, (old, data, entry, overhead) in candidates.items()
                    if len(data) + overhead + sum(n / uses[k] for _, n, k in entry.parts) >= old]
        if not rejected:
            break
        for path in rejected:
            del candidates[path]

    baseline = sum(c.old for c in candidates.values())
    chunks = set()
    bodies = Counter(c.entry.body for c in candidates.values())
    selected = {}

    def store_body(key, data, entries):
        key, data, entries = share_map_body(key, data, entries, labels, seen, edits)
        if data is not None:
            publish(dest / (key + '.bin'), data)
        chunks.add(key + '.bin')
        return entries

    def catalog_slot(path):
        folder, name = catalog_key(path)
        return manifests[folder + '.json'], name

    def record(path, entry):
        result = [*entry, edits[path]] if path in edits else entry
        catalog, name = catalog_slot(path)
        catalog[name] = result

    for key, data, entries in groups(candidates, uses):
        # Do not break up bundles or bodies already shared across files.
        if len(entries) == 1 and bodies[key] == 1:
            path = next(iter(entries))
            better = packed_model(path, checked_model(path, entries[path].sha), candidates[path])
            if better:
                _, data, entry = better
                key, entries = entry.body[0], {path: entry}
        selected.update(store_body(key, data, entries))

    publish_images(dest, selected, chunks, gear_textures)
    for path, entry in selected.items():
        record(path, entry)

    for old, (key, data, entries) in small_bundles(small):
        baseline += old
        for path, entry in store_body(key, data, entries).items():
            record(path, entry)

    # Geometry and animation reuse also work without shared images.
    for path in paths:
        catalog, name = catalog_slot(path)
        if name in catalog:
            continue
        result = packed_model(path, path.read_bytes())
        if result:
            old, data, entry = result
            baseline += old
            record(path, store_body(entry.body[0], data, {path: entry})[path])

    return manifests, chunks, baseline


def isolated_model(raw, sha):
    """One source determines its own recipe, even after the last peer leaves."""
    # A fixed filename allowance makes encoding independent of the source path.
    estimate = Path('model.glb')
    parts = []
    for start, size, key in images(raw):
        # Keep compressible data in the body. Already-compressed images can
        # be shared by content alone, without looking for a second consumer.
        image = raw[start:start+size]
        if len(gzip.compress(image, compresslevel=9, mtime=0)) + min(512, size // 20) >= size:
            parts.append((start, size, key))
    if parts:
        masked = bytearray(raw)
        for start, size, _ in parts:
            masked[start:start+size] = bytes(size)
        old = len(gzip.compress(raw, compresslevel=9, mtime=0))
        data = model_codec.pack_stream(masked)
        entry = Recipe(sha, digest(data)[:32], len(raw), parts)
        candidate = Candidate(old, data, entry, entry_cost(estimate, entry))
        better = packed_model(estimate, raw, candidate)
        if better:
            _, data, entry = better
        # Bound the single-owner payload penalty even with many small slots.
        image_bytes = sum({key: n for _, n, key in parts}.values())
        if len(data) + image_bytes <= old + min(MAX_EXTRA, old // 10):
            return old, data, entry
    return packed_model(estimate, raw)


def isolated_models(dest, folders, state):
    """A private index avoids repeating codec selection on unchanged GLBs."""
    # Changing either encoder or the local Deflate implementation invalidates
    # old decisions. This state never enters a public catalog or a release.
    version = digest(Path(__file__).read_bytes() + Path(model_codec.__file__).read_bytes()
                     + (sys.version + zlib.ZLIB_RUNTIME_VERSION).encode())
    prior = {}
    if state.parent.is_dir() and not state.is_symlink():
        try:
            saved = read_index(state)
            records = saved.get('records')
            if (isinstance(records, dict) and saved.get('version') == version and
                    saved.get('digest') == digest(model_codec.compact(records))):
                prior = records
        except (ValueError, RecursionError):
            pass  # A damaged private cache can always be rebuilt from originals.
    current, verified, manifests = {}, {}, {}
    baseline = 0

    def reusable(sha, size):
        record = prior.get(sha)
        if not isinstance(record, list) or len(record) != 3:
            return
        old, entry, files = record
        if entry is None:
            return record if record == [0, None, {}] else None
        if (type(old) is not int or old <= 0 or not isinstance(files, dict)
                or not isinstance(entry, list) or len(entry) != 4 or entry[0] != sha or entry[2] != size):
            return
        # Never let a partial file list retire a live image or retain a peer's
        # chunks. Isolated entries only use literal image keys and one body.
        body, parts = entry[1], entry[3]
        if isinstance(body, list):
            if (len(body) not in (2, 3) or type(body[1]) is not int or not 5 <= body[1] <= MAX_MODEL
                    or len(body) == 3 and body[2] not in ('xyz', 'pred')):
                return
            body = body[0]
        elif not parts:
            return
        if not isinstance(body, str) or not isinstance(parts, list) or len(parts) > MAX_IMAGES:
            return
        required = {body + '.bin'}
        last = 0
        for part in parts:
            if not isinstance(part, list) or len(part) != 3:
                return
            at, n, key = part
            if (type(at) is not int or type(n) is not int or not isinstance(key, str)
                    or at < last or n < MIN_TEXTURE or at + n > size):
                return
            last = at + n
            required.add(key + '.img')
        if required != files.keys():
            return
        for name, expected in files.items():
            if not CHUNK.fullmatch(name) or not isinstance(expected, str) or not expected.startswith(name[:32]):
                return
            if verified.get(name) == expected:
                continue
            target = dest / name
            if (target.is_symlink() or not target.is_file() or target.stat().st_size > MAX_MODEL + 65536
                    or digest(target.read_bytes()) != expected):
                return
        return record

    def build(raw, sha):
        result = isolated_model(raw, sha)
        if not result:
            return [0, None, {}]
        old, data, entry = result
        files = {}

        def emit(name, payload):
            fingerprint = digest(payload)
            if verified.get(name) != fingerprint:
                publish(dest / name, payload)
            files[name] = fingerprint

        emit(digest(data)[:32] + '.bin', data)
        for start, size, key in entry.parts:
            emit(key + '.img', raw[start:start+size])
        return [old, entry, files]

    for folder, paths in folders.items():
        entries = manifests[folder + '.json'] = {}
        for path in paths:
            raw = path.read_bytes()
            sha = digest(raw)
            if sha not in current:
                current[sha] = reusable(sha, len(raw)) or build(raw, sha)
            old, entry, files = current[sha]
            verified.update(files)
            if entry:
                entries[catalog_key(path)[1]] = entry
                baseline += old
    if state.parent.is_dir():
        publish(state, model_codec.compact({'version': version, 'records': current,
                                            'digest': digest(model_codec.compact(current))}))
    return manifests, set(verified), baseline


def pack_models(client, *, gear_textures=frozenset(), scene=True, core=False,
                isolated=False, exclude=frozenset()):
    public = Path(client) / 'public'
    root, dest = public / 'game-assets', public / 'munew-models'
    if public.is_symlink() or root.is_symlink() or dest.is_symlink() or (Path(client) / '.git').is_symlink():
        raise ValueError('Refusing to follow symlinks in the model cache')
    dest.mkdir(parents=True, exist_ok=True)
    folders = {}
    for folder in sorted(root.glob('*')):
        selected = (scene and SCENE.fullmatch(folder.name)) or (core and folder.name in CORE)
        if not selected or folder.is_symlink() or not folder.is_dir():
            continue
        folders[folder.name] = [path for path in model_files(folder)
                                if not path.is_symlink() and path.is_file() and path.stat().st_size <= MAX_MODEL
                                and path.relative_to(public).as_posix() not in exclude]

    if isolated:
        cache = Path(client) / '.git/munew-model-cache.json'
        manifests, chunks, baseline = isolated_models(dest, folders, cache)
    else:
        manifests, chunks, baseline = grouped_models(dest, folders, gear_textures)

    # Retire only our own old files, after all new chunks and indexes are live.
    state = Path(client) / '.git/munew-models.json'
    old = read_index(state)
    for index in old:
        if index.endswith('.json') and (SCENE.fullmatch(index[:-5]) or index[:-5] in CORE):
            manifests.setdefault(index, {})
    total = sum((dest / name).stat().st_size for name in chunks)
    for index, entries in manifests.items():
        data = encode_catalog(entries)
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
    mode = 'Isolated' if isolated else 'Shared'
    print(f'{mode} models: {count} GLBs, gzip {baseline} -> cache {total} bytes including catalogs')

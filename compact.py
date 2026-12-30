"""Optional compact deployment of a built MuNew client, with reversible file aliases."""
import argparse
import base64
from contextlib import contextmanager
from dataclasses import dataclass, field
import gzip
import io
import json
from pathlib import Path
import shutil
import zlib

from release import (MAX_INDEX, MAX_SLICES, MAX_TREE, REPLAY, SLICES, check, inventory, location, recipes,
                     replay_api, replay_summary, safe, share_model_ranges, stream)

FORMAT = 'munew-compact-1'
ATLAS_FORMAT = 'munew-compact-2'
REPLAY_FORMAT = 'munew-compact-3'
# Rebuild once at startup, never recompress in the HTTP request path.
MAX_REPLAY_CACHE = 32 * 1024 * 1024
INDEX = 'catalog.json.gz'
# Avoid inflating a large GLB to reach a tiny embedded image on a cold read.
MAX_IMAGE_END = 512 * 1024
MAX_ATLAS = 256 * 1024


@contextmanager
def destination(source, target):
    root, out = location(source), location(target)
    check(root.is_dir(), 'Expected a source directory')
    check(root.resolve() not in out.resolve().parents, 'Place output outside the source tree')
    out.mkdir(mode=0o700)
    try:
        yield root, out
    except BaseException:
        shutil.rmtree(out)
        raise


@dataclass(frozen=True)
class Asset:
    path: Path
    size: int
    sha: str
    compressed: bool = False
    offset: int = 0
    section: bool = False
    pieces: tuple = ()
    memory: bytes | None = field(default=None, repr=False)

    def open(self):
        if self.memory is not None:
            return io.BytesIO(self.memory)
        path = location(self.path)
        src = gzip.open(path, 'rb') if self.compressed else path.open('rb')
        if self.pieces:
            # Read in GLB order so even a reversed atlas needs one inflate.
            out = io.BytesIO()
            with src:
                for start, length, at in self.pieces:
                    check(src.seek(start) == start, 'Missing atlas slice')
                    data = src.read(length)
                    check(len(data) == length, 'Truncated atlas slice')
                    out.seek(at)
                    out.write(data)
            out.seek(0)
            return out
        try:
            if self.offset:
                check(src.seek(self.offset) == self.offset, 'Missing wrapper')
            return src
        except BaseException:
            src.close()
            raise

    def verify(self, dst=None):
        with self.open() as src:
            check(stream(src, self.size, dst, exact=not self.section) == self.sha, f'Asset changed: {self.path}')


def alias(row, assets, atlases=False):
    # Resolve references once, never follow a chain while handling requests.
    name, size, sha, prior, op = row
    check(type(op) is int, 'Invalid compact operation')
    if op == SLICES:
        # Only an image entirely inside one earlier model is a cheap alias.
        if not name.endswith('.img'):
            return
        check(isinstance(prior, list) and 1 <= len(prior) <= MAX_SLICES and
              (len(prior) == 1 or (atlases and size <= MAX_ATLAS)), 'Invalid image slices')
        pieces = []
        cursor = 0
        for part in prior:
            check(isinstance(part, list) and len(part) == 4, 'Invalid image slice')
            at, length, model, start = part
            check(safe(model) in assets and model.lower().endswith('.glb') and
                  model == prior[0][2], 'Invalid image source')
            source = assets[model]
            check(source.memory is None and not source.section and all(type(v) is int for v in (at, length, start)) and
                  at == cursor and length > 0 and 0 <= start <= source.size - length,
                  'Invalid image bounds')
            pieces.append((source.offset + start, length, at))
            cursor += length
        check(cursor == size, 'Incomplete atlas')
        pieces.sort()
        end = 0
        for start, length, _ in pieces:
            check(start >= end, 'Overlapping atlas source')
            end = start + length
        if source.compressed and end > MAX_IMAGE_END:
            return
        if len(pieces) == 1:
            return Asset(source.path, size, sha, source.compressed, pieces[0][0], True)
        return Asset(source.path, size, sha, source.compressed, section=True, pieces=tuple(pieces))

    check(safe(prior) in assets, 'Invalid compact reference')
    source = assets[prior]
    if op == 0:
        check((source.size, source.sha) == (size, sha), 'Invalid duplicate')
        return source
    check(source.memory is None, 'Invalid derived source')
    if op == -1:
        if not source.compressed and not source.offset and not source.section:
            return Asset(source.path, size, sha, True)
    else:
        check(op in (4, 24) and source.size == size + op, 'Invalid wrapper')
        if not source.offset and not source.section:
            return Asset(source.path, size, sha, source.compressed, op)
    # Unusual nested wrappers or gzip-of-gzip stay as physical files.
    return None


def atlas_hints(root, files):
    """Read optional model metadata only as hints. Confirm the bytes before dropping a file."""
    result = {}
    limit = 1024 * 1024
    for name, (size, _) in files.items():
        path = Path(name)
        if path.parent.name != 'munew-models' or path.suffix != '.json' or size > limit:
            continue
        try:
            entries = json.loads((root / name).read_bytes())
            if isinstance(entries, dict) and isinstance(entries.get('gzip'), str):
                data = base64.b64decode(entries['gzip'], validate=True)
                with gzip.GzipFile(fileobj=io.BytesIO(data)) as src:
                    raw = src.read(limit + 1)
                if len(raw) > limit or len(raw) != entries.get('size'):
                    continue
                entries = json.loads(raw)
        except (ValueError, OSError, EOFError, zlib.error, RecursionError):
            continue
        if not isinstance(entries, dict):
            continue
        for filename, entry in entries.items():
            model = (path.parent.parent / 'game-assets' / path.stem / filename).as_posix()
            if (model not in files or not model.lower().endswith('.glb') or
                    not isinstance(entry, list) or len(entry) not in (4, 5) or
                    not isinstance(entry[3], list) or len(entry[3]) > MAX_SLICES):
                continue
            groups = {}
            for part in entry[3]:
                if not isinstance(part, list) or len(part) != 5:
                    continue
                start, length, key, at, total = part
                if not isinstance(key, str) or not all(type(v) is int for v in (start, length, at, total)):
                    continue
                image = (path.parent / (key + '.img')).as_posix()
                if image in files and total == files[image][0] and key == files[image][1][:32]:
                    groups.setdefault(image, {}).setdefault(at, [at, length, model, start])
            for image, parts in groups.items():
                if 1 < len(parts) and files[image][0] <= MAX_ATLAS:
                    result.setdefault(image, sorted(parts.values()))
    return result


def pack(source, target, *, model_replay=False):
    with destination(source, target) as (root, out):
        files, dirs = inventory(root)
        store = out / 'files'
        store.mkdir()
        rows = list(recipes(root, files))
        if any(name.endswith('.img') for name in files):
            share_model_ranges(root, rows)
        hints = atlas_hints(root, files) if any(len(r) == 3 and r[0].endswith('.img') for r in rows) else {}
        version = FORMAT
        if model_replay and replay_api().apply_replays(root, files, rows, budget=MAX_REPLAY_CACHE):
            version = REPLAY_FORMAT
        assets = {}
        physical = stored = total = 0
        for row in rows:
            name, size, sha = row[:3]
            total += size
            if len(row) == 5 and row[4] == REPLAY:
                # apply_replays verified the exact bytes. These are the last
                # rows, and no other alias uses them as its source.
                continue
            item = alias(row, assets) if len(row) == 5 else None
            if item is None and name in hints:
                parts = hints[name]
                if size > len(json.dumps(parts)) + 128:
                    try:
                        item = alias([name, size, sha, parts, SLICES], assets, atlases=True)
                        if item:
                            item.verify()
                            row[3:] = [parts, SLICES]
                            if version == FORMAT:
                                version = ATLAS_FORMAT
                    except ValueError:
                        item = None  # Stale model catalog. Store the actual file.
            if item is None:
                item = Asset(store / name, size, sha)
                item.path.parent.mkdir(parents=True, exist_ok=True)
                with item.path.open('xb') as dst:
                    Asset(root / name, size, sha).verify(dst)
                stored += size
                physical += 1
                del row[3:]
            assets[name] = item

        raw = json.dumps([version, dirs, rows], separators=(',', ':')).encode()
        check(len(raw) <= MAX_INDEX, 'Compact catalog too large')
        index = gzip.compress(raw, compresslevel=9, mtime=0)
        with (out / INDEX).open('xb') as dst:
            dst.write(index)
        info = ', ' + replay_summary(rows) + ' in RAM' if model_replay else ''
        print(f'Compact: {len(rows)} URLs, {physical} stored assets, '
              f'{total} -> {stored + len(index)} bytes including catalog{info}')


def load(source):
    """Verify the deployment before serving any URL or writing a restored tree."""
    root = location(source)
    index = location(root / INDEX)
    store = location(root / 'files')
    check(store.is_dir() and index.is_file(), 'Expected a compact directory')
    with gzip.open(index, 'rb') as src:
        raw = src.read(MAX_INDEX + 1)
    check(len(raw) <= MAX_INDEX, 'Compact catalog too large')
    doc = json.loads(raw)
    check(isinstance(doc, list) and len(doc) == 3 and doc[0] in (FORMAT, ATLAS_FORMAT, REPLAY_FORMAT),
          'Invalid compact format')
    _, dirs, rows = doc
    check(isinstance(dirs, list) and isinstance(rows, list), 'Invalid compact catalog')
    folders = {''}
    for name in dirs:
        check(safe(name) not in folders and name.rpartition('/')[0] in folders, 'Invalid directory')
        folders.add(name)

    assets = {}
    total = 0
    physical, _ = inventory(store)
    remaining = MAX_REPLAY_CACHE

    def read_model(name, size):
        model = assets.get(name)
        check(model is not None and model.size == size and model.memory is None, 'Invalid model source')
        with model.open() as src:
            return src.read(size + 1)

    for row in rows:
        check(isinstance(row, list) and len(row) in (3, 5), 'Invalid compact entry')
        name, size, sha = row[:3]
        check(safe(name) not in assets and name not in folders and name.rpartition('/')[0] in folders,
              'Duplicate or misplaced asset')
        check(type(size) is int and 0 <= size <= MAX_TREE - total, 'Invalid compact size')
        total += size
        if len(row) == 3:
            check(physical.pop(name, None) == (size, sha), f'Missing or damaged asset: {name}')
            item = Asset(store / name, size, sha)
        elif doc[0] == REPLAY_FORMAT and type(row[4]) is int and row[4] == REPLAY:
            check(size <= remaining, 'Model cache over budget')
            data = replay_api().rebuild(name, size, sha, row[3], read_model)
            item = Asset(store / name, size, sha, memory=data)
            remaining -= size
        else:
            item = alias(row, assets, atlases=doc[0] in (ATLAS_FORMAT, REPLAY_FORMAT))
            check(item is not None, 'Unsupported compact reference')
            if row[4] != 0:
                item.verify()
        assets[name] = item
    check(not physical, 'Unexpected files in compact store')
    return dirs, assets


def unpack(source, target):
    with destination(source, target) as (root, out):
        dirs, assets = load(root)
        for name in dirs:
            (out / name).mkdir()
        for name, item in assets.items():
            with (out / name).open('xb') as dst:
                item.verify(dst)
        print(f'Restored {len(assets)} verified files')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='mode', required=True)
    for name in ('pack', 'unpack', 'verify', 'serve'):
        cmd = commands.add_parser(name)
        cmd.add_argument('source')
        if name in ('pack', 'unpack'):
            cmd.add_argument('target')
        elif name == 'serve':
            cmd.add_argument('--port', type=int, default=4173)
        if name == 'pack':
            cmd.add_argument('--model-replay', action='store_true',
                             help='rebuild verified model bodies in memory on startup (up to 32 MiB)')
    args = parser.parse_args()
    try:
        if args.mode == 'serve':
            from compact_http import serve
            serve(load(args.source)[1], args.port)
        elif args.mode == 'verify':
            print(f'Verified {len(load(args.source)[1])} URLs')
        elif args.mode == 'pack':
            pack(args.source, args.target, model_replay=args.model_replay)
        else:
            unpack(args.source, args.target)
    except (ValueError, OSError, EOFError, zlib.error) as error:
        parser.error(str(error))

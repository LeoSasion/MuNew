"""Optional compact deployment of a built MuNew client, with reversible file aliases."""
import argparse
from contextlib import contextmanager
from dataclasses import dataclass
import gzip
import json
from pathlib import Path
import shutil
import zlib

from release import (MAX_INDEX, MAX_TREE, SLICES, check, inventory, location, recipes,
                     safe, share_model_ranges, stream)

FORMAT = 'munew-compact-1'
INDEX = 'catalog.json.gz'
# Avoid inflating a large GLB to reach a tiny embedded image on a cold read.
MAX_IMAGE_END = 512 * 1024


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

    def open(self):
        path = location(self.path)
        src = gzip.open(path, 'rb') if self.compressed else path.open('rb')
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


def alias(row, assets):
    # Resolve references once, never follow a chain while handling requests.
    name, size, sha, prior, op = row
    check(type(op) is int, 'Invalid compact operation')
    if op == SLICES:
        # Only an image entirely inside one earlier model is a cheap alias.
        if not name.endswith('.img'):
            return
        check(isinstance(prior, list) and len(prior) == 1 and
              isinstance(prior[0], list) and len(prior[0]) == 4, 'Invalid image slice')
        at, length, model, start = prior[0]
        check(safe(model) in assets and model.lower().endswith('.glb'), 'Invalid image source')
        source = assets[model]
        check(all(type(v) is int for v in (at, length, start)) and at == 0 and length == size and
              size > 0 and 0 <= start <= source.size - size, 'Invalid image bounds')
        offset = source.offset + start
        if not source.compressed or offset + size <= MAX_IMAGE_END:
            return Asset(source.path, size, sha, source.compressed, offset, True)
        return

    check(safe(prior) in assets, 'Invalid compact reference')
    source = assets[prior]
    if op == 0:
        check((source.size, source.sha) == (size, sha), 'Invalid duplicate')
        return source
    if op == -1:
        if not source.compressed and not source.offset and not source.section:
            return Asset(source.path, size, sha, True)
    else:
        check(op in (4, 24) and source.size == size + op, 'Invalid wrapper')
        if not source.offset and not source.section:
            return Asset(source.path, size, sha, source.compressed, op)
    # Unusual nested wrappers or gzip-of-gzip stay as physical files.
    return None


def pack(source, target):
    with destination(source, target) as (root, out):
        files, dirs = inventory(root)
        store = out / 'files'
        store.mkdir()
        rows = list(recipes(root, files))
        if any(name.endswith('.img') for name in files):
            share_model_ranges(root, rows)
        assets = {}
        physical = stored = total = 0
        for row in rows:
            name, size, sha = row[:3]
            total += size
            item = alias(row, assets) if len(row) == 5 else None
            if item is None:
                item = Asset(store / name, size, sha)
                item.path.parent.mkdir(parents=True, exist_ok=True)
                with item.path.open('xb') as dst:
                    Asset(root / name, size, sha).verify(dst)
                stored += size
                physical += 1
                del row[3:]
            assets[name] = item

        raw = json.dumps([FORMAT, dirs, rows], separators=(',', ':')).encode()
        check(len(raw) <= MAX_INDEX, 'Compact catalog too large')
        index = gzip.compress(raw, compresslevel=9, mtime=0)
        with (out / INDEX).open('xb') as dst:
            dst.write(index)
        print(f'Compact: {len(rows)} URLs, {physical} stored assets, '
              f'{total} -> {stored + len(index)} bytes including catalog')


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
    check(isinstance(doc, list) and len(doc) == 3 and doc[0] == FORMAT, 'Invalid compact format')
    _, dirs, rows = doc
    check(isinstance(dirs, list) and isinstance(rows, list), 'Invalid compact catalog')
    folders = {''}
    for name in dirs:
        check(safe(name) not in folders and name.rpartition('/')[0] in folders, 'Invalid directory')
        folders.add(name)

    assets = {}
    total = 0
    physical, _ = inventory(store)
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
        else:
            item = alias(row, assets)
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
    args = parser.parse_args()
    try:
        if args.mode == 'serve':
            from compact_http import serve
            serve(load(args.source)[1], args.port)
        elif args.mode == 'verify':
            print(f'Verified {len(load(args.source)[1])} URLs')
        else:
            (pack if args.mode == 'pack' else unpack)(args.source, args.target)
    except (ValueError, OSError, EOFError, zlib.error) as error:
        parser.error(str(error))

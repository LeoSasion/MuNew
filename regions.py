"""Ship a static build as core.mu plus one independently verified .mu per World folder."""
import argparse
import base64
from contextlib import contextmanager
import gzip
from io import BytesIO
import json
from pathlib import Path
import re
import shutil
import tempfile
import zipfile
import zlib

import release
from release import check, location

FORMAT = 'munew-regions-1'
WORLD = re.compile(r'World[0-9]{1,10}')
NATIVE = re.compile(r'(?:game-assets(?:-v097d)?/(?:World|Object)|Data(?:-v097d)?/World)'
                    r'([0-9]{1,10})(?:/|$)')
INDEX = re.compile(r'munew-(?:(models/Object|terrain/World)([0-9]{1,10})|models/(?:Monster|NPC))\.json')
MAX_CATALOG = 4 * 1024 * 1024


def catalog(path):
    """Read only generated indexes, including the optional compressed GLB table."""
    check(path.stat().st_size <= MAX_CATALOG, 'Large cache index')
    data = json.loads(path.read_bytes())
    if isinstance(data.get('gzip'), str):
        size = data['size']
        check(type(size) is int and 0 < size <= MAX_CATALOG, 'Invalid catalog length')
        with gzip.GzipFile(fileobj=BytesIO(base64.b64decode(data['gzip'], validate=True))) as f:
            raw = f.read(size + 1)
        check(len(raw) == size, 'Wrong catalog size')
        data = json.loads(raw)
    return data


def cache_owners(root, files):
    # A map needs every chunk referenced by its catalog. Keep chunks used
    # by multiple maps in core. Unknown formats stay there too, including
    # the entire family if we cannot establish all the references.
    owners, unknown = {}, set()

    def claim(name, group):
        if owners.setdefault(name, group) != group:
            owners[name] = 'core'

    for name in files:
        match = INDEX.fullmatch(name)
        if not match and name != 'munew-sprites/index.json':
            continue
        prefix = name.partition('/')[0] + '/'
        if prefix in unknown:
            continue
        try:
            data = catalog(root / name)
            if not match:
                for path, image in data.items():
                    check(re.fullmatch(r'[a-f0-9]{24}\.(png|webp)', image), 'Unknown sprite key')
                    tile = re.fullmatch(r'world([0-9]{1,10})/mini_map\.ozt', path.lower())
                    claim(prefix + image, 'World' + tile[1] if tile else 'core')
                continue
            group = 'World' + match[2] if match[2] else 'core'
            claim(name, group)
            if prefix == 'munew-terrain/':
                for key, *_ in data['files'].values():
                    claim(prefix + key + '.bin', group)
            else:
                for _, body, _, parts in data.values():
                    key = body[0] if isinstance(body, list) else body
                    claim(prefix + key + '.bin', group)
                    for part in parts:
                        check(isinstance(part, list) and len(part) in (3, 5), 'Unknown image reference')
                        image = part[2]
                        if isinstance(image, str):
                            claim(prefix + image + '.img', group)
        except (AttributeError, EOFError, KeyError, IndexError, OSError, RecursionError,
                TypeError, ValueError, zlib.error):
            unknown.add(prefix)
    return {name: group for name, group in owners.items() if not name.startswith(tuple(unknown))}


def partition(root):
    files, dirs = release.inventory(root)
    owners = cache_owners(root, files)
    groups = {'core': ({}, set())}

    def group_for(name):
        native = NATIVE.match(name)
        key = 'World' + native[1] if native else owners.get(name.removesuffix('.gz'), 'core')
        return groups.setdefault(key, ({}, set()))

    for name in dirs:
        group_for(name)[1].add(name)
    for name, item in files.items():
        group_for(name)[0][name] = item
    for key, (members, folders) in groups.items():
        # Each archive must also work with release.py on its own. Include
        # shared ancestor directories even if this world has no files.
        for name in (*folders, *members):
            parent = name.rpartition('/')[0]
            while parent and parent not in folders:
                folders.add(parent)
                parent = parent.rpartition('/')[0]
        yield key, members, sorted(folders)


@contextmanager
def destination(source, output):
    root, target = location(source), location(output)
    check(root.is_dir(), 'Expected an input directory')
    check(root.resolve() not in target.resolve().parents, 'Place output outside the input tree')
    target.mkdir(mode=0o700)
    try:
        yield root, target
    except BaseException:
        shutil.rmtree(target)
        raise


def checksum(path, size):
    check(location(path).is_file() and path.stat().st_size == size, f'Invalid archive: {path.name}')
    with path.open('rb') as src:
        return release.stream(src, size)


def pack(source, output):
    with destination(source, output) as (root, target):
        entries = []
        for key, members, folders in partition(root):
            path = target / (key + '.mu')
            release.pack(root, path, selection=(members, folders))
            size = path.stat().st_size
            entries.append({'id': key, 'bytes': size, 'sha256': checksum(path, size),
                            'unpacked': sum(n for n, _ in members.values())})
        index = json.dumps({'format': FORMAT, 'packs': entries}, separators=(',', ':')).encode()
        check(len(index) <= release.MAX_INDEX, 'Too many regions')
        with (target / 'regions.json').open('xb') as dst:
            dst.write(index)


def read_index(root):
    path = location(root / 'regions.json')
    check(path.is_file() and path.stat().st_size <= release.MAX_INDEX, 'Invalid region index')
    data = json.loads(path.read_bytes())
    check(isinstance(data, dict) and data.get('format') == FORMAT and isinstance(data.get('packs'), list),
          'Invalid region index')
    groups, total = {}, 0
    for entry in data['packs']:
        check(isinstance(entry, dict), 'Invalid group')
        key, size, sha, length = (entry.get(k) for k in ('id', 'bytes', 'sha256', 'unpacked'))
        check(isinstance(key, str) and (key == 'core' or WORLD.fullmatch(key)) and key not in groups,
              'Invalid or duplicate group')
        check(type(size) is int and size > 0 and type(length) is int and 0 <= length <= release.MAX_TREE - total
              and isinstance(sha, str) and re.fullmatch('[0-9a-f]{64}', sha), 'Invalid archive record')
        groups[key] = size, sha, length
        total += length
    check('core' in groups, 'Missing core group')
    return groups


def merge(source, target):
    # release.unpack has verified each file. Rename on the same filesystem
    # rather than copying a whole map or linking it back into the originals.
    total = 0
    for child in source.iterdir():
        path = target / child.name
        if child.is_dir():
            path.mkdir(exist_ok=True)
            total += merge(child, path)
        else:
            check(not path.exists(), f'File belongs to multiple groups: {path}')
            total += child.stat().st_size
            child.rename(path)
    source.rmdir()
    return total


def unpack(source, output, worlds=(), *, core_only=False):
    with destination(source, output) as (root, target):
        groups = read_index(root)
        check(not (worlds and core_only), 'Choose worlds or --core-only')
        requested = set(worlds)
        check(requested <= groups.keys() - {'core'}, 'Unknown world')
        selected = requested if core_only or worlds else groups.keys() - {'core'}
        # Unselected files need not be present on this machine.
        with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
            part = Path(tmp) / 'part'
            for key in ['core', *sorted(selected)]:
                size, sha, length = groups[key]
                archive = root / (key + '.mu')
                check(checksum(archive, size) == sha, f'Damaged archive: {key}')
                release.unpack(archive, part)
                check(merge(part, target) == length, f'Invalid restored size: {key}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest='mode', required=True)
    build = modes.add_parser('pack')
    build.add_argument('dist')
    build.add_argument('new_dir')
    restore = modes.add_parser('unpack')
    restore.add_argument('packages')
    restore.add_argument('new_dist')
    restore.add_argument('worlds', nargs='*', help='World1 World2 ... (all by default)')
    restore.add_argument('--core-only', action='store_true')
    args = parser.parse_args()
    try:
        if args.mode == 'pack':
            pack(args.dist, args.new_dir)
        else:
            unpack(args.packages, args.new_dist, args.worlds, core_only=args.core_only)
    except (OSError, ValueError, EOFError, zipfile.BadZipFile, zlib.error) as error:
        parser.error(str(error))

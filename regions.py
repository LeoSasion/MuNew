"""Ship a static build as verified core, world and optional shared cache archives."""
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
SHARED_FORMAT = 'munew-regions-2'
WORLD = re.compile(r'World[0-9]{1,10}')
SHARED = re.compile(r'Shared[1-9][0-9]{0,9}')
NATIVE = re.compile(r'(?:game-assets(?:-v097d)?/(?:World|Object)|Data(?:-v097d)?/World)'
                    r'([0-9]{1,10})(?:/|$)')
INDEX = re.compile(r'munew-(?:(models/Object|terrain/World)([0-9]{1,10})|models/(?:Monster|NPC|Item|Skill|Effect|Logo))\.json')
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
    # A map needs every chunk referenced by its catalog. Keep the whole
    # family in core if we cannot establish all the references.
    owners, unknown = {}, set()

    def claim(name, group):
        owners.setdefault(name, set()).add(group)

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
                for entry in data.values():
                    check(isinstance(entry, list) and len(entry) in (4, 5), 'Unknown model recipe')
                    _, body, _, parts = entry[:4]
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


def partition(root, *, shared=None):
    files, dirs = release.inventory(root)
    owners = cache_owners(root, files)
    groups = {'core': ({}, set())}

    def group_for(name):
        native = NATIVE.match(name)
        users = owners.get(name.removesuffix('.gz'))
        key = 'core'
        if native:
            key = 'World' + native[1]
        elif users and 'core' not in users:
            if len(users) == 1:
                key = next(iter(users))
            elif shared is not None:
                # One archive per exact set of consumers. Never duplicate a
                # file, even when several selected worlds need the same chunk.
                key = shared.setdefault(tuple(sorted(users)), f'Shared{len(shared) + 1}')
        return groups.setdefault(key, ({}, set()))

    for name in dirs:
        group_for(name)[1].add(name)
    for name, item in files.items():
        group_for(name)[0][name] = item
    # A reduced build can contain only shared minimaps for some worlds.
    for users in shared or ():
        for world in users:
            groups.setdefault(world, ({}, set()))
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


def pack(source, output, *, split_shared=False, model_replay=False):
    with destination(source, output) as (root, target):
        entries, shared = [], {}
        for key, members, folders in partition(root, shared=shared if split_shared else None):
            path = target / (key + '.mu')
            release.pack(root, path, selection=(members, folders), model_replay=model_replay)
            size = path.stat().st_size
            entries.append({'id': key, 'bytes': size, 'sha256': checksum(path, size),
                            'unpacked': sum(n for n, _ in members.values())})
        data = {'format': FORMAT, 'packs': entries}
        if shared:
            data.update(format=SHARED_FORMAT, shared={key: users for users, key in shared.items()})
        index = json.dumps(data, separators=(',', ':')).encode()
        check(len(index) <= release.MAX_INDEX, 'Too many regions')
        with (target / 'regions.json').open('xb') as dst:
            dst.write(index)


def read_index(root):
    path = location(root / 'regions.json')
    check(path.is_file() and path.stat().st_size <= release.MAX_INDEX, 'Invalid region index')
    data = json.loads(path.read_bytes())
    check(isinstance(data, dict) and data.get('format') in (FORMAT, SHARED_FORMAT) and isinstance(data.get('packs'), list),
          'Invalid region index')
    split = data['format'] == SHARED_FORMAT
    groups, total = {}, 0
    for entry in data['packs']:
        check(isinstance(entry, dict), 'Invalid group')
        key, size, sha, length = (entry.get(k) for k in ('id', 'bytes', 'sha256', 'unpacked'))
        check(isinstance(key, str) and key not in groups and
              (key == 'core' or WORLD.fullmatch(key) or (split and SHARED.fullmatch(key))),
              'Invalid or duplicate group')
        check(type(size) is int and size > 0 and type(length) is int and 0 <= length <= release.MAX_TREE - total
              and isinstance(sha, str) and re.fullmatch('[0-9a-f]{64}', sha), 'Invalid archive record')
        groups[key] = size, sha, length
        total += length
    check('core' in groups, 'Missing core group')
    shared = data.get('shared', {})
    check(isinstance(shared, dict) and shared.keys() == {k for k in groups if SHARED.fullmatch(k)},
          'Missing or unknown shared archives')
    for users in shared.values():
        check(isinstance(users, list) and len(users) >= 2 and
              all(isinstance(k, str) and WORLD.fullmatch(k) and k in groups for k in users) and
              len(set(users)) == len(users), 'Invalid shared archive owners')
    return groups, shared


def selection(root, worlds=(), *, core_only=False):
    groups, shared = read_index(root)
    check(not (worlds and core_only), 'Choose worlds or --core-only')
    available = {k for k in groups if WORLD.fullmatch(k)}
    selected = set(worlds) if core_only or worlds else available
    check(selected <= available, 'Unknown world')
    needed = {k for k, users in shared.items() if not selected.isdisjoint(users)}
    return {k: groups[k] for k in ['core', *sorted(selected | needed)]}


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
        groups = selection(root, worlds, core_only=core_only)
        # Unselected files need not be present on this machine.
        with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
            part = Path(tmp) / 'part'
            for key, (size, sha, length) in groups.items():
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
    build.add_argument('--split-shared', action='store_true', help='Separate caches by the worlds using them')
    build.add_argument('--model-replay', action='store_true', help='reuse GLBs within each independent archive')
    listing = modes.add_parser('list', help='List the files needed to unpack selected worlds')
    listing.add_argument('packages')
    restore = modes.add_parser('unpack')
    restore.add_argument('packages')
    restore.add_argument('new_dist')
    for mode in (listing, restore):
        mode.add_argument('worlds', nargs='*', help='World1 World2 ... (all by default)')
        mode.add_argument('--core-only', action='store_true')
    args = parser.parse_args()
    try:
        if args.mode == 'pack':
            pack(args.dist, args.new_dir, split_shared=args.split_shared, model_replay=args.model_replay)
        elif args.mode == 'list':
            files = selection(location(args.packages), args.worlds, core_only=args.core_only)
            print('regions.json')
            for name in files:
                print(name + '.mu')
        else:
            unpack(args.packages, args.new_dist, args.worlds, core_only=args.core_only)
    except (OSError, ValueError, EOFError, zipfile.BadZipFile, zlib.error) as error:
        parser.error(str(error))

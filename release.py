"""Losslessly ship a built client. Restore its complete static tree before serving."""
import argparse
import base64
from contextlib import ExitStack, contextmanager
import gzip
import hashlib
from io import BytesIO
from itertools import chain
import json
from pathlib import Path, PureWindowsPath
import shutil
import stat
import zipfile
import zlib

FORMAT = 'munew-release-1'
DELTA = 'munew-delta-1'
RANGE_FORMAT = 'munew-release-2'
RANGE_DELTA = 'munew-delta-2'
REPLAY_FORMAT = 'munew-release-3'
REPLAY_DELTA = 'munew-delta-3'
SLICES = -2  # [target offset, length, prior model path, source offset]
REPLAY = -3  # Rebuild the exact shared cache body from prior GLBs.
MAX_SLICES = 64
MAX_SOURCES = 262144
BLOCK = 128 * 1024
MAX_INDEX = 64 * 1024 * 1024
MAX_TREE = 16 * 1024 * 1024 * 1024
WRAPPERS = {'.ozj': 24, '.ozt': 4}


def check(condition, message):
    if not condition:
        raise ValueError(message)


def location(path):
    path = Path(path)
    check(not any(parent.is_symlink() for parent in (path, *path.parents)), 'No symbolic links in paths')
    return path


@contextmanager
def destination(source, target):
    """Create a separate output tree, removing only our own partial work on failure."""
    root, out = location(source), location(target)
    check(root.is_dir(), 'Expected an input directory')
    check(root.resolve() not in out.resolve().parents, 'Place output outside the input tree')
    out.mkdir(mode=0o700)
    try:
        yield root, out
    except BaseException:
        shutil.rmtree(out)
        raise


def safe(name):
    # Reject both POSIX and Windows path tricks even on the other platform.
    check(isinstance(name, str) and not any(c in name for c in '\x00\\:'), 'Unsafe path')
    for part in name.split('/'):
        check(part and part not in ('.', '..') and part[-1] not in '. '
              and not PureWindowsPath(part).is_reserved(), f'Unsafe path: {name!r}')
    return name


def stream(source, size, output=None, exact=True):
    """Hash and optionally copy exactly the declared range without buffering a whole GLB."""
    sha = hashlib.sha256()
    transfer(source, size, sha, output)
    check(not exact or not source.read(1), 'Unexpected trailing data')
    return sha.hexdigest()


def transfer(source, size, sha, output, message='Truncated file'):
    while size:
        chunk = source.read(min(size, 1024 * 1024))
        check(chunk, message)
        size -= len(chunk)
        sha.update(chunk)
        if output is not None:
            output.write(chunk)


def read_blocks(src, size):
    for offset in range(0, size, BLOCK):
        length = min(size - offset, BLOCK)
        part = src.read(length)
        check(len(part) == length, 'Truncated file')
        yield offset, part
    check(not src.read(1), 'Unexpected trailing data')


def inventory(root, blocks=None):
    files, dirs = {}, []
    total = 0

    def visit(folder, prefix=''):
        nonlocal total
        for path in sorted(folder.iterdir()):
            # Every ancestor was validated before descent. Archive input
            # still goes through safe() with the complete untrusted path.
            name = prefix + safe(path.name)
            info = path.lstat()
            if stat.S_ISDIR(info.st_mode):
                dirs.append(name)
                visit(path, name + '/')
            else:
                check(stat.S_ISREG(info.st_mode), f'No links or special files: {path}')
                total += info.st_size
                check(total <= MAX_TREE, 'Tree exceeds release limit')
                with path.open('rb') as src:
                    if blocks is None or info.st_size <= BLOCK:
                        digest = stream(src, info.st_size)
                        files[name] = info.st_size, digest
                        if blocks is not None and info.st_size:
                            blocks.setdefault(digest, (path, 0, info.st_size))
                    else:
                        sha = hashlib.sha256()
                        for offset, part in read_blocks(src, info.st_size):
                            sha.update(part)
                            key = hashlib.sha256(part).hexdigest()
                            blocks.setdefault(key, (path, offset, len(part)))
                        files[name] = info.st_size, sha.hexdigest()

    visit(root)
    return files, dirs


def read_catalog(path, limit):
    """Read a plain or compressed cache table bounded by the caller's budget."""
    with path.open('rb') as src:
        raw = src.read(limit + 1)
    return decode_catalog(raw, limit)


def decode_catalog(raw, limit):
    check(len(raw) <= limit, 'Large cache index')
    data = json.loads(raw)
    if isinstance(data, dict) and isinstance(data.get('gzip'), str):
        size = data.get('size')
        check(type(size) is int and 0 < size <= limit, 'Invalid catalog length')
        with gzip.GzipFile(fileobj=BytesIO(base64.b64decode(data['gzip'], validate=True))) as src:
            raw = src.read(size + 1)
        check(len(raw) == size, 'Wrong catalog size')
        data = json.loads(raw)
    check(isinstance(data, dict), 'Invalid cache index')
    return data


def recipes(root, files):
    # Sidecars precede originals. An OZT can itself come from a .gz and
    # subsequently supply a TGA. Store the exact gzip bytes, never recompress
    # in an attempt to reproduce a particular encoder's output.
    images, sizes, ordered = set(), set(), []
    for name, (size, sha) in files.items():
        ext = Path(name).suffix.lower()
        if ext in ('.jpg', '.jpeg', '.tga'):
            sizes.add(size)
            images.add(sha)
        priority = 0 if ext == '.gz' else 1 if ext in WRAPPERS else 3 if ext == '.img' else 2
        ordered.append((priority, name, ext))

    refs = {}
    ordered.sort()
    for _, name, ext in ordered:
        size, sha = files[name]
        # Optional last two fields: prior path and operation. -1 inflates,
        # 0 copies, and 4 or 24 strip the corresponding wrapper.
        ref = refs.get(sha, [])
        yield [name, size, sha, *ref]
        if not ref or ref[-1] != 0:
            refs[sha] = [name, 0]

        if ext == '.gz' and name[:-3] in files:
            expected, original = files[name[:-3]]
            if original in refs:
                continue
            try:
                with gzip.open(root / name, 'rb') as src:
                    if stream(src, expected) == original:
                        refs[original] = [name, -1]
            except (gzip.BadGzipFile, EOFError, ValueError, zlib.error):
                pass  # Invalid or stale sidecar: store both independently.
        elif ext in WRAPPERS and size > WRAPPERS[ext]:
            prefix = WRAPPERS[ext]
            # Trimmed builds usually have no matching standalone images.
            if size - prefix not in sizes:
                continue
            with (root / name).open('rb') as src:
                src.seek(prefix)
                image = stream(src, size - prefix)
            if image in images:
                refs.setdefault(image, [name, prefix])


def fingerprint(files, dirs):
    data = json.dumps([sorted(dirs), sorted(files.items())], separators=(',', ':')).encode()
    return hashlib.sha256(data).hexdigest()


def baseline(base, destination):
    root = location(base)
    check(root.is_dir(), 'Expected a base directory')
    check(root.resolve() not in destination.resolve().parents, 'Place output outside the base tree')
    blocks = {}
    files, dirs = inventory(root, blocks)
    return files, dirs, blocks


def split_rows(root, rows, blocks):
    # An inline block is represented by null. Other blocks reference content
    # in the verified baseline, including renamed or deleted files.
    for row in rows:
        if len(row) != 3:
            continue
        name, size, sha = row
        if size <= BLOCK:
            if sha in blocks:
                row.append([sha])
            continue
        keys = []
        with (root / name).open('rb') as src:
            for _, part in read_blocks(src, size):
                key = hashlib.sha256(part).hexdigest()
                keys.append(key if key in blocks else None)
        if any(keys):
            row.append(keys)


def model_views(root, name, size, sha, *, textures_only, sizes=None):
    from models import glb_ranges

    raw = (root / name).read_bytes()
    check(len(raw) == size and hashlib.sha256(raw).hexdigest() == sha,
          f'Model changed during packing: {name}')
    for at, length in glb_ranges(raw, textures_only=textures_only, minimum=512):
        if sizes is None or length in sizes:
            yield at, length, hashlib.sha256(memoryview(raw)[at:at+length]).hexdigest()


def share_model_ranges(root, rows):
    """Reference embedded data in earlier GLBs, even gzip-backed originals."""
    # Keep release.py usable alone for both unpacking and ordinary packing.
    if not Path(__file__).with_name('models.py').is_file():
        return False
    raw_models = any(len(row) == 3 and row[1] >= 512 and row[0].lower().endswith('.glb') for row in rows)
    if not raw_models and not any(len(r) == 3 and r[1] >= 512 and r[0].lower().endswith('.img') for r in rows):
        return False
    from models import MAX_MODEL

    # A local range reference costs much less than an HTTP request. Keep
    # small repeated views here without increasing the runtime request count.
    known = {}
    changed = False
    for row in rows:
        name, size, sha = row[:3]
        if size < 512 or size > MAX_MODEL:
            continue
        spans = []
        if name.lower().endswith('.glb'):
            found = {}
            for at, length, key in model_views(root, name, size, sha, textures_only=not raw_models):
                if key not in known:
                    if len(known) + len(found) < MAX_SOURCES:
                        found.setdefault(key, (name, at))
                elif len(row) == 3 and len(spans) < MAX_SLICES:
                    spans.append([at, length, *known[key]])
            # Don't reference an unfinished file, even when a GLB repeats a view.
            known.update(found)
        elif len(row) == 3 and name.lower().endswith('.img') and sha in known:
            spans.append([0, size, *known[sha]])
        if spans and sum(span[1] for span in spans) > len(json.dumps(spans)) + 128:
            row.extend([spans, SLICES])
            changed = True
    return changed


def share_images(root, rows, base_models=None):
    """Compact stores and unchanged delta sources can supply images, never other GLB slices."""
    prefix = 'munew-models/' if base_models is not None else ''
    wanted = {r[2]: r for r in rows if len(r) == 3 and r[1] >= 512 and
              r[0].startswith(prefix) and r[0].endswith('.img')}
    if not wanted or not Path(__file__).with_name('models.py').is_file():
        return False
    from models import MAX_MODEL

    # Keep the release planner's view selection and first-source order.
    sizes = {r[1] for r in wanted.values()}
    textures = base_models is not None or not any(
        len(r) == 3 and r[1] >= 512 and r[0].lower().endswith('.glb') for r in rows)
    sources = base_models if base_models is not None else (
        r[:3] for r in rows if r[0].lower().endswith('.glb'))
    matched = False
    for name, size, sha in sources:
        if not 512 <= size <= MAX_MODEL:
            continue
        for at, length, key in model_views(root, name, size, sha, textures_only=textures, sizes=sizes):
            row = wanted.get(key)
            if row is None or row[1] != length:
                continue
            spans = [[0, length, name, at]]
            if length > len(json.dumps(spans)) + 128:
                row.extend([spans, SLICES])
                matched = True
                del wanted[key]
                if not wanted:
                    return True
    return matched


class PriorReader(ExitStack):
    """Retain only the latest source, including across literal gaps."""
    path = None

    def at(self, path, offset):
        if self.path != path:
            self.close()
            self.src = self.enter_context(path.open('rb'))
            self.path = path
        self.src.seek(offset)
        return self.src


def copy_ranges(payload, dst, size, spans, restored, target):
    check(isinstance(spans, list) and 0 < len(spans) <= MAX_SLICES, 'Invalid slice count')
    pos = 0
    sha = hashlib.sha256()

    with PriorReader() as previous:
        for span in spans:
            check(isinstance(span, list) and len(span) == 4, 'Invalid model slice')
            at, length, prior, start = span
            check(type(at) is int and type(length) is int and type(start) is int and
                  pos <= at and length > 0 and at + length <= size and start >= 0, 'Invalid model range')
            check(safe(prior) in restored and prior.lower().endswith('.glb') and
                  start + length <= restored[prior][0], 'Invalid model source')
            transfer(payload, at - pos, sha, dst)
            transfer(previous.at(target / prior, start), length, sha, dst)
            pos = at + length
    transfer(payload, size - pos, sha, dst)
    return sha.hexdigest()


def write_row(root, row, payload):
    # Hash the complete source while streaming only literals to the archive.
    name, size, expected = row[:3]
    skip = ()
    if len(row) == 4:
        skip = ((i * BLOCK, min(BLOCK, size - i * BLOCK)) for i, key in enumerate(row[3]) if key is not None)
    elif len(row) == 5:
        if row[4] not in (SLICES, REPLAY):
            return  # Rebuilt from another target file.
        skip = row[3] if row[4] == SLICES else ((0, size),)
    with (root / name).open('rb') as src:
        message = f'Source changed: {name}'
        sha, pos = hashlib.sha256(), 0
        for at, length, *_ in skip:
            transfer(src, at - pos, sha, payload, message)
            transfer(src, length, sha, None, message)
            pos = at + length
        transfer(src, size - pos, sha, payload, message)
        check(not src.read(1) and sha.hexdigest() == expected, message)


def replay_api():
    # Legacy releases can still be unpacked with a standalone release.py.
    try:
        import model_replay
    except ImportError as error:
        raise ValueError(f'Model replay requires the matching MuNew tools ({error})') from error
    return model_replay


def replay_summary(rows):
    sizes = [r[1] for r in rows if len(r) == 5 and r[4] == REPLAY]
    return f'{len(sizes)} model bodies ({sum(sizes)} bytes) to rebuild'


def pack(root, archive, base=None, *, selection=None, model_replay=False):
    """Write one archive and return its stored and original byte counts."""
    root, archive = location(root), location(archive)
    check(root.is_dir(), 'Expected a directory')
    check(root.resolve() not in archive.resolve().parents, 'Place archive outside the source tree')
    # regions.py can partition a single verified inventory without copying
    # input files or rescanning all other maps for every independent region.
    if selection is not None:
        check(base is None, 'A partial selection cannot be a delta')
        files, dirs = selection
        # Validate each member, but walk a shared parent chain only once.
        checked = set()
        for name in chain(dirs, files):
            path = root / safe(name)
            folder = name.rpartition('/')[0]
            if folder not in checked:
                location(path.parent)
                checked.add(folder)
            check(not path.is_symlink(), 'No symbolic links in paths')
    else:
        files, dirs = inventory(root)
    if base is None:
        rows = list(recipes(root, files))
        manifest = [FORMAT, dirs, rows]
    else:
        old, old_dirs, blocks = baseline(base, archive)
        changed = {k: v for k, v in files.items() if v != old.get(k)}
        rows = list(recipes(root, changed))
        split_rows(root, rows, blocks)
        manifest = [DELTA, fingerprint(old, old_dirs), fingerprint(files, dirs),
                    sorted(set(old_dirs) - set(dirs)), sorted(set(dirs) - set(old_dirs)),
                    sorted(old.keys() - files.keys()), rows]
    if share_model_ranges(root, rows):
        manifest[0] = RANGE_FORMAT if base is None else RANGE_DELTA
    # An unchanged GLB in the base is available before any delta rows.
    if model_replay and base is not None:
        unchanged = ((name, size, sha) for name, (size, sha) in files.items()
                     if name not in changed and name.endswith('.glb'))
        if share_images(root, rows, unchanged):
            manifest[0] = RANGE_DELTA
    if model_replay and replay_api().apply_replays(root, files, rows):
        manifest[0] = REPLAY_FORMAT if base is None else REPLAY_DELTA
    index = json.dumps(manifest, separators=(',', ':')).encode()
    check(len(index) <= MAX_INDEX, 'Release index too large')
    handle = archive.open('xb')
    try:
        with handle, zipfile.ZipFile(handle, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as bundle:
            bundle.writestr(zipfile.ZipInfo('index.json'), index, compress_type=zipfile.ZIP_DEFLATED,
                            compresslevel=9)
            # A single data stream avoids tens of thousands of ZIP headers.
            with bundle.open('data', 'w', force_zip64=True) as payload:
                for row in rows:
                    write_row(root, row, payload)
    except BaseException:
        archive.unlink()
        raise
    total = sum(size for size, _ in files.values())
    reused = len(files) - len(rows) + sum(len(row) == 5 for row in rows)
    info = ', ' + replay_summary(rows) if model_replay else ''
    size = archive.stat().st_size
    print(f'Packed {len(files)} files ({reused} reused), {total} -> {size} bytes{info}')
    return size, total


def restore_blocks(payload, dst, size, keys, blocks):
    check(isinstance(keys, list) and len(keys) == (size + BLOCK - 1) // BLOCK, 'Invalid block count')
    sha = hashlib.sha256()
    with PriorReader() as previous:
        for i, key in enumerate(keys):
            length = min(size - i * BLOCK, BLOCK)
            if key is None:
                part = payload.read(length)
            else:
                check(isinstance(key, str) and key in blocks, 'Unknown block')
                path, offset, n = blocks[key]
                check(n == length, 'Invalid block length')
                part = previous.at(path, offset).read(n)
                check(hashlib.sha256(part).hexdigest() == key, 'Base block changed')
            check(len(part) == length, 'Truncated block')
            sha.update(part)
            dst.write(part)
    return sha.hexdigest()


def delta_plan(manifest, base, target):
    check(len(manifest) == 7 and manifest[0] in (DELTA, RANGE_DELTA, REPLAY_DELTA),
          'Expected a delta archive with --base')
    _, before, after, removed_dirs, added_dirs, removed, rows = manifest
    check(all(isinstance(x, list) for x in (removed_dirs, added_dirs, removed, rows)), 'Invalid delta')
    old, old_dirs, blocks = baseline(base, target)
    check(fingerprint(old, old_dirs) == before, 'Wrong base directory')
    for names in (removed_dirs, added_dirs, removed):
        for name in names:
            safe(name)
        check(len(names) == len(set(names)), 'Duplicate delta path')
    check(set(removed_dirs) <= set(old_dirs) and not set(added_dirs).intersection(old_dirs)
          and set(removed) <= old.keys(), 'Invalid removal or directory')
    dirs = sorted((set(old_dirs) - set(removed_dirs)) | set(added_dirs))
    changed = set(removed)
    for row in rows:
        check(isinstance(row, list) and len(row) in (3, 4, 5), 'Invalid delta record')
        name = safe(row[0])
        check(name not in changed, 'Duplicate delta file')
        changed.add(name)
    kept = {k: v for k, v in old.items() if k not in changed}
    return dirs, rows, kept, blocks, after


def replay_reader(root, files, suffix=''):
    def read(name, size):
        check(safe(name) in files and name.endswith(suffix) and
              type(size) is int and size == files[name][0], 'Invalid replay source')
        with (root / name).open('rb') as src:
            raw = src.read(size + 1)
        check(len(raw) == size and hashlib.sha256(raw).hexdigest() == files[name][1], 'Replay source changed')
        return raw
    return read


def unpack(archive, target, base=None):
    """Restore a new tree and return the total size of its verified files."""
    archive, target = location(archive), location(target)
    check(archive.is_file(), 'Expected a regular archive')
    with zipfile.ZipFile(archive) as bundle:
        check(sorted(bundle.namelist()) == ['data', 'index.json'] and
              not any(stat.S_ISLNK(i.external_attr >> 16) for i in bundle.infolist()), 'Unexpected ZIP layout')
        check(bundle.getinfo('index.json').file_size <= MAX_INDEX, 'Release index too large')
        manifest = json.loads(bundle.read('index.json'))
        check(isinstance(manifest, list), 'Invalid release index')
        if base is None:
            check(len(manifest) == 3 and manifest[0] in (FORMAT, RANGE_FORMAT, REPLAY_FORMAT),
                  'Expected full release, supply --base for a delta')
            _, dirs, rows = manifest
            check(isinstance(dirs, list) and isinstance(rows, list), 'Invalid release index')
            kept, blocks, after = {}, None, None
        else:
            dirs, rows, kept, blocks, after = delta_plan(manifest, base, target)
        replay = manifest[0] in (REPLAY_FORMAT, REPLAY_DELTA)
        ranges = replay or manifest[0] in (RANGE_FORMAT, RANGE_DELTA)
        target.mkdir(mode=0o700)  # An existing destination is never touched.
        try:
            for name in dirs:
                (target / safe(name)).mkdir()
            total, restored = 0, {}
            for name, (size, sha) in kept.items():
                with (Path(base) / name).open('rb') as src, (target / name).open('xb') as dst:
                    check(stream(src, size, dst) == sha, f'Base changed: {name}')
                restored[name] = size, sha
                total += size
            read_model = replay_reader(target, restored, '.glb') if replay else None
            with bundle.open('data') as payload:
                for row in rows:
                    check(isinstance(row, list) and len(row) in (3, 4, 5), 'Invalid file record')
                    name, size, sha = row[:3]
                    check(type(size) is int and 0 <= size <= MAX_TREE - total, 'Invalid file size')
                    total += size
                    with (target / safe(name)).open('xb') as dst:
                        if len(row) == 3:
                            actual = stream(payload, size, dst, exact=False)
                        elif len(row) == 4:
                            check(blocks is not None, 'Block reference in full release')
                            actual = restore_blocks(payload, dst, size, row[3], blocks)
                        elif ranges and type(row[4]) is int and row[4] == SLICES:
                            actual = copy_ranges(payload, dst, size, row[3], restored, target)
                        elif replay and type(row[4]) is int and row[4] == REPLAY:
                            data = replay_api().rebuild(name, size, sha, row[3], read_model)
                            check(len(data) == size, 'Wrong replay body size')
                            dst.write(data)
                            actual = hashlib.sha256(data).hexdigest()
                        else:
                            prior, op = row[3:]
                            check(safe(prior) in restored and type(op) is int and op in (-1, 0, 4, 24),
                                  'Invalid source reference')
                            with (gzip.open if op == -1 else open)(target / prior, 'rb') as src:
                                if op > 0:
                                    check(len(src.read(op)) == op, 'Missing image header')
                                actual = stream(src, size, dst)
                    check(actual == sha, f'Checksum mismatch: {name}')
                    restored[name] = size, sha
                check(not payload.read(1), 'Unused release data')
            if base is not None:
                check(fingerprint(restored, dirs) == after, 'Wrong target tree')
        except BaseException:
            shutil.rmtree(target)
            raise
    print(f'Restored {len(restored)} verified files, {total} bytes')
    return total


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(required=True)
    for function, source, output in [(pack, 'dist', 'archive'), (unpack, 'archive', 'new-dir')]:
        command = modes.add_parser(function.__name__)
        command.set_defaults(run=function)
        command.add_argument('--base', metavar='old-dir', help='create or apply a block delta using this tree')
        if function is pack:
            command.add_argument('--model-replay', action='store_true',
                                 help='rebuild verified shared model bodies from the original GLBs on unpack')
        command.add_argument('source', metavar=source)
        command.add_argument('target', metavar=output)
    args = parser.parse_args()
    try:
        if args.run is pack:
            pack(args.source, args.target, args.base, model_replay=args.model_replay)
        else:
            unpack(args.source, args.target, args.base)
    except (OSError, ValueError, EOFError, zipfile.BadZipFile, zlib.error) as error:
        parser.error(str(error))

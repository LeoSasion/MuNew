"""Losslessly ship a built client. Restore its complete static tree before serving."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path, PureWindowsPath
import shutil
import stat
import zipfile
import zlib

FORMAT = 'munew-release-1'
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
    while size:
        chunk = source.read(min(size, 1024 * 1024))
        check(chunk, 'Truncated file')
        size -= len(chunk)
        sha.update(chunk)
        if output is not None:
            output.write(chunk)
    check(not exact or not source.read(1), 'Unexpected trailing data')
    return sha.hexdigest()


def inventory(root):
    files, dirs = {}, []
    total = 0

    def visit(folder):
        nonlocal total
        for path in sorted(folder.iterdir()):
            name = safe(path.relative_to(root).as_posix())
            info = path.lstat()
            if stat.S_ISDIR(info.st_mode):
                dirs.append(name)
                visit(path)
            else:
                check(stat.S_ISREG(info.st_mode), f'No links or special files: {path}')
                total += info.st_size
                check(total <= MAX_TREE, 'Tree exceeds release limit')
                with path.open('rb') as src:
                    files[name] = info.st_size, stream(src, info.st_size)

    visit(root)
    return files, dirs


def recipes(root, files):
    # Sidecars precede originals. An OZT can itself come from a .gz and
    # subsequently supply a TGA. Store the exact gzip bytes, never recompress
    # in an attempt to reproduce a particular encoder's output.
    def order(name):
        ext = Path(name).suffix.lower()
        return (0 if ext == '.gz' else 1 if ext in WRAPPERS else 2), name

    refs = {}
    images = {sha for name, (_, sha) in files.items()
              if Path(name).suffix.lower() in ('.jpg', '.jpeg', '.tga')}
    for name in sorted(files, key=order):
        size, sha = files[name]
        # Optional last two fields: prior path and operation. -1 inflates,
        # 0 copies, and 4 or 24 strip the corresponding wrapper.
        ref = refs.get(sha, [])
        yield [name, size, sha, *ref]
        if not ref or ref[-1] != 0:
            refs[sha] = [name, 0]

        ext = Path(name).suffix.lower()
        if ext == '.gz' and name[:-3] in files:
            expected, original = files[name[:-3]]
            try:
                with gzip.open(root / name, 'rb') as src:
                    if stream(src, expected) == original:
                        refs.setdefault(original, [name, -1])
            except (gzip.BadGzipFile, EOFError, ValueError, zlib.error):
                pass  # Invalid or stale sidecar: store both independently.
        elif ext in WRAPPERS and size > WRAPPERS[ext]:
            prefix = WRAPPERS[ext]
            with (root / name).open('rb') as src:
                src.seek(prefix)
                image = stream(src, size - prefix)
            if image in images:
                refs.setdefault(image, [name, prefix])


def pack(root, archive):
    root, archive = location(root), location(archive)
    check(root.is_dir(), 'Expected a directory')
    check(root.resolve() not in archive.resolve().parents, 'Place archive outside the source tree')
    files, dirs = inventory(root)
    rows = list(recipes(root, files))
    index = json.dumps([FORMAT, dirs, rows], separators=(',', ':')).encode()
    check(len(index) <= MAX_INDEX, 'Release index too large')
    handle = archive.open('xb')
    try:
        with handle, zipfile.ZipFile(handle, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as bundle:
            bundle.writestr(zipfile.ZipInfo('index.json'), index, compress_type=zipfile.ZIP_DEFLATED,
                            compresslevel=9)
            # A single data stream avoids tens of thousands of ZIP headers.
            with bundle.open('data', 'w', force_zip64=True) as payload:
                for row in rows:
                    if len(row) == 3:
                        name, size, sha = row
                        with (root / name).open('rb') as src:
                            check(stream(src, size, payload) == sha, f'Source changed: {name}')
    except BaseException:
        archive.unlink()
        raise
    total = sum(row[1] for row in rows)
    reused = sum(len(row) == 5 for row in rows)
    print(f'Packed {len(rows)} files ({reused} reused), {total} -> {archive.stat().st_size} bytes')


def unpack(archive, target):
    archive, target = location(archive), location(target)
    check(archive.is_file(), 'Expected a regular archive')
    with zipfile.ZipFile(archive) as bundle:
        check(sorted(bundle.namelist()) == ['data', 'index.json'] and
              not any(stat.S_ISLNK(i.external_attr >> 16) for i in bundle.infolist()), 'Unexpected ZIP layout')
        check(bundle.getinfo('index.json').file_size <= MAX_INDEX, 'Release index too large')
        manifest = json.loads(bundle.read('index.json'))
        check(isinstance(manifest, list) and len(manifest) == 3 and manifest[0] == FORMAT,
              'Unknown release format')
        _, dirs, rows = manifest
        check(isinstance(dirs, list) and isinstance(rows, list), 'Invalid release index')
        target.mkdir(mode=0o700)  # An existing destination is never touched.
        try:
            for name in dirs:
                (target / safe(name)).mkdir()
            total, restored = 0, set()
            with bundle.open('data') as payload:
                for row in rows:
                    check(isinstance(row, list) and len(row) in (3, 5), 'Invalid file record')
                    name, size, sha = row[:3]
                    check(type(size) is int and 0 <= size <= MAX_TREE - total, 'Invalid file size')
                    total += size
                    with (target / safe(name)).open('xb') as dst:
                        if len(row) == 3:
                            actual = stream(payload, size, dst, exact=False)
                        else:
                            prior, op = row[3:]
                            check(safe(prior) in restored and type(op) is int and op in (-1, 0, 4, 24),
                                  'Invalid source reference')
                            with (gzip.open if op == -1 else open)(target / prior, 'rb') as src:
                                if op > 0:
                                    check(len(src.read(op)) == op, 'Missing image header')
                                actual = stream(src, size, dst)
                    check(actual == sha, f'Checksum mismatch: {name}')
                    restored.add(name)
                check(not payload.read(1), 'Unused release data')
        except BaseException:
            shutil.rmtree(target)
            raise
    print(f'Restored {len(rows)} verified files, {total} bytes')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(required=True)
    for function, source, destination in [(pack, 'dist', 'archive'), (unpack, 'archive', 'new-dir')]:
        command = modes.add_parser(function.__name__)
        command.set_defaults(run=function)
        command.add_argument('source', metavar=source)
        command.add_argument('target', metavar=destination)
    args = parser.parse_args()
    try:
        args.run(args.source, args.target)
    except (OSError, ValueError, EOFError, zipfile.BadZipFile, zlib.error) as error:
        parser.error(str(error))

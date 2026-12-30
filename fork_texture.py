"""Give a single source glTF/GLB its own copy of an external image."""
import argparse
import json
import os
from pathlib import Path
import posixpath
import shutil
import stat
import struct
import tempfile
from urllib.parse import quote

import asset_refs


def _path(client, name, extensions):
    root, *parts = name.split('/')
    if (root not in ('game-assets', 'Data') or not parts or
            any(p in ('', '.', '..') for p in parts) or
            any(c in name for c in ('\\', ':', '\0')) or
            posixpath.splitext(name)[1].lower() not in extensions):
        raise ValueError(f'Invalid asset path or file type: {name}')
    base = client / 'public' if root == 'game-assets' else client
    return asset_refs._checked(base / name)


def _rewrite(src, out, model, source, dest):
    binary = model.lower().endswith('.glb')
    doc, _ = asset_refs._document(src, binary)
    relative = quote(posixpath.relpath(dest, posixpath.dirname(model)))
    count = 0
    for image in doc.get('images', []):
        uri = image.get('uri', '')
        if asset_refs._resolve(model, uri) == source:
            path = uri.split('#', 1)[0].split('?', 1)[0]
            image['uri'] = relative + uri[len(path):]
            count += 1
    if not count:
        raise ValueError(f'{model} has no external image reference to {source}')
    header = json.dumps(doc, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode()
    if binary:
        header += b' ' * (-len(header) % 4)
    if len(header) > asset_refs.MAX_JSON:
        raise ValueError('Updated glTF JSON exceeds the size limit')
    if binary:
        # Only the JSON chunk changes. BIN and vendor chunks stay byte-for-byte intact.
        src.seek(12)
        old_size, = struct.unpack('<I', src.read(4))
        total = os.fstat(src.fileno()).st_size - old_size + len(header)
        if total > asset_refs.MAX_MODEL:
            raise ValueError('Updated GLB exceeds the size limit')
        out.write(struct.pack('<4sIII4s', b'glTF', 2, total, len(header), b'JSON'))
        src.seek(20 + old_size)
    out.write(header)
    if binary:
        shutil.copyfileobj(src, out)
    return count


def _version(path):
    info = asset_refs._checked(path).stat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError(f'Expected a regular file: {path}')
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def fork(client, model, source, dest):
    """Copy source to a new file and retarget every matching image in model."""
    client = Path(client)
    owner = _path(client, model, asset_refs.MODEL)
    texture = _path(client, source, asset_refs.TEXTURE)
    target = _path(client, dest, asset_refs.TEXTURE)
    if len({p.split('/')[0] for p in (model, source, dest)}) != 1:
        raise ValueError('All paths must be in the same asset tree')
    if texture.suffix.lower() != target.suffix.lower():
        raise ValueError('The new texture must keep the source file extension')
    if target.exists():
        raise FileExistsError(f'Destination already exists: {dest}')
    previous = _version(owner), _version(texture)
    with tempfile.TemporaryDirectory(dir=owner.parent, prefix='.fork-') as tmp:
        staged = Path(tmp) / owner.name
        with owner.open('rb') as src, staged.open('xb') as out:
            count = _rewrite(src, out, model, source, dest)
        shutil.copymode(owner, staged)
        target.parent.mkdir(parents=True, exist_ok=True)
        # Exclusive creation protects an existing file even if it appeared
        # after validation. Never unlink a destination we did not create.
        copy = asset_refs._checked(target).open('xb')
        created = os.fstat(copy.fileno())
        try:
            with copy, texture.open('rb') as src:
                shutil.copyfileobj(src, copy)
            if (previous != (_version(owner), _version(texture)) or
                    not os.path.samestat(created, asset_refs._checked(target).stat())):
                raise ValueError('Model or texture changed during the copy')
            os.replace(staged, owner)
        except BaseException:
            if target.exists() and os.path.samestat(created, asset_refs._checked(target).stat()):
                target.unlink()
            raise
    return count


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('model', metavar='MODEL')
    parser.add_argument('source', metavar='SOURCE')
    parser.add_argument('dest', metavar='DEST')
    parser.add_argument('--client', type=Path, default=Path(__file__).resolve().parent / 'runtime/client')
    args = parser.parse_args()
    try:
        count = fork(args.client, args.model, args.source, args.dest)
    except (OSError, ValueError, struct.error, RecursionError) as exc:
        parser.error(f'{args.model}: {exc}')
    print(f'{args.model} now uses {args.dest} in {count} image slot(s).')


if __name__ == '__main__':
    main()

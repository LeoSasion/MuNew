"""Estimate embedded GLB image storage from headers without changing any assets.

Count one allocation per image entry, per distinct payload within each model,
and per distinct payload across the entire selection. These are scenarios for
all inputs held together. The renderer may load a subset or need other copies
for different sampling or colour spaces. Excludes driver overhead and padding.
"""
import argparse
from collections import Counter, defaultdict
import hashlib
from io import BytesIO
import json
from pathlib import Path

import asset_refs
from art import Image


def footprint(width, height):
    """RGBA8 and hypothetical 16-byte 4x4 blocks, including small mip tails."""
    if width < 1 or height < 1:
        raise ValueError('Invalid image dimensions')
    result = {}
    rgba = blocks = 0
    while True:
        rgba += width * height * 4
        blocks += ((width + 3) // 4) * ((height + 3) // 4) * 16
        if not result:
            result.update(rgba8Base=rgba, block4x4Base=blocks)
        if width == height == 1:
            break
        width, height = max(1, width // 2), max(1, height // 2)
    return dict(result, rgba8MipChain=rgba, block4x4MipChain=blocks)


def _models(root):
    for file in sorted(root.iterdir()):
        if file.is_symlink():
            raise ValueError(f'Refusing a symlink: {file}')
        if file.is_dir():
            yield from _models(file)
        elif file.suffix.lower() == '.glb':
            if not file.is_file():
                raise ValueError(f'Not a regular file: {file}')
            yield file


def _embedded(file, skipped):
    # One record per images[] entry. Never open URIs or resolve sidecars.
    with file.open('rb') as src:
        doc, blob = asset_refs._document(src, True)
        views = doc.get('bufferViews', [])
        budget = asset_refs.MAX_MODEL
        for image in doc.get('images', []):
            if 'uri' in image:
                skipped['dataURI' if image['uri'][:5].lower() == 'data:' else 'externalURI'] += 1
                continue
            i = image.get('bufferView')
            if not isinstance(views, list) or type(i) is not int or not 0 <= i < len(views):
                raise ValueError('Invalid image bufferView')
            view = views[i]
            if not isinstance(view, dict) or type(view.get('buffer')) is not int:
                raise ValueError('Invalid image buffer')
            if not blob or view['buffer'] != 0:
                skipped['nonEmbeddedBuffer'] += 1
                continue
            offset, length = view.get('byteOffset', 0), view.get('byteLength')
            if (type(offset) is not int or type(length) is not int or length <= 0
                    or not 0 <= offset <= blob[1] - length):
                raise ValueError('Invalid image bounds')
            budget -= length
            if budget < 0:
                raise ValueError('Excessive overlapping image data')
            src.seek(blob[0] + offset)
            data = src.read(length)
            if len(data) != length:
                raise ValueError('Truncated image')
            yield data


def _total(rows):
    keys = ['encoded', *footprint(1, 1)]
    result = dict.fromkeys(keys, 0)
    result['images'] = 0
    for row in rows:
        result['images'] += 1
        for name in keys:
            result[name] += row[name]
    return result


def audit(directory, top=5):
    if not Image:
        raise ValueError('Install Pillow to read image dimensions')
    root = asset_refs._checked(Path(directory).absolute())
    skipped, formats = Counter(), Counter()
    payloads, owners, models = {}, defaultdict(list), []
    entries, within = [], []
    for file in _models(root):
        name = file.relative_to(root).as_posix()
        unique = {}
        try:
            for data in _embedded(file, skipped):
                digest = hashlib.sha256(data).hexdigest()
                if digest not in payloads:
                    try:
                        with Image.open(BytesIO(data), formats=['PNG', 'JPEG', 'WEBP']) as image:
                            width, height = image.size
                            payloads[digest] = dict(format=image.format, width=width, height=height,
                                                    encoded=len(data), **footprint(width, height))
                    except (OSError, ValueError, Image.DecompressionBombError, KeyError):
                        skipped['unsupportedOrInvalidImage'] += 1
                        continue
                row = payloads[digest]
                unique[digest] = row
                entries.append(row)
                formats[row['format']] += 1
        except (ValueError, RecursionError) as exc:
            raise ValueError(f'{file}: {exc}') from exc
        for digest in unique:
            owners[digest].append(name)
        within.extend(unique.values())
        models.append(dict(model=name, **_total(unique.values())))
    if not models:
        raise ValueError(f'No GLBs in {root}')
    shared = [dict(sha256=key, models=names, duplicateMipBytes=(len(names) - 1) * payloads[key]['rgba8MipChain'])
              for key, names in owners.items() if len(names) > 1]
    return dict(units='bytes', models=len(models), formats=dict(formats), skipped=dict(skipped),
                perImage=_total(entries), distinctPerModel=_total(within),
                distinctOverall=_total(payloads.values()), duplicates=len(entries) - len(payloads),
                sharedImages=len(shared),
                largestModels=sorted(models, key=lambda row: -row['rgba8MipChain'])[:top],
                mostSharedBytes=sorted(shared, key=lambda row: -row['duplicateMipBytes'])[:top])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', nargs='?', type=Path,
                        default=Path(__file__).resolve().parent / 'runtime/client/public/game-assets/Monster')
    parser.add_argument('--top', type=int, default=5, help='largest model and duplicate lists')
    args = parser.parse_args()
    if args.top < 0:
        parser.error('--top must be nonnegative')
    try:
        print(json.dumps(audit(args.directory, args.top), ensure_ascii=False, indent=2))
    except (OSError, ValueError) as exc:
        parser.exit(1, f'{exc}\n')


if __name__ == '__main__':
    main()

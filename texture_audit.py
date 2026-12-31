"""Estimate embedded GLB image storage from headers without changing any assets.

Count one allocation per image entry, per distinct payload within each model,
and per distinct payload across the entire selection. These are scenarios for
all inputs held together. The renderer may load a subset or need other copies
for different sampling or colour spaces. Excludes driver overhead and padding.
"""
import argparse
from collections import Counter
from heapq import nlargest
import stat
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


def _total(rows, count=lambda row: 1):
    keys = ['encoded', *footprint(1, 1)]
    result = dict.fromkeys(keys, 0)
    result['images'] = 0
    for row in rows:
        n = count(row)
        result['images'] += n
        for name in keys:
            result[name] += row[name] * n
    return result


def _measure(data):
    try:
        with Image.open(BytesIO(data), formats=['PNG', 'JPEG', 'WEBP']) as image:
            width, height = image.size
            return dict(format=image.format, encoded=len(data), **footprint(width, height),
                        models=[], count=0)
    except (OSError, ValueError, Image.DecompressionBombError, KeyError):
        return None


def audit(directory, top=5):
    if not Image:
        raise ValueError('Install Pillow to read image dimensions')
    root = Path(directory).absolute()
    skipped, formats = Counter(), Counter()
    payloads, models = {}, []
    for name, file, info in asset_refs.files(root):
        if file.suffix.lower() != '.glb':
            continue
        if not stat.S_ISREG(info.st_mode):
            raise ValueError(f'Not a regular file: {file}')
        unique = []
        try:
            with file.open('rb') as src:
                for digest, data in asset_refs.image_hashes(src, True, skipped=skipped):
                    if digest not in payloads:
                        payloads[digest] = _measure(data)
                    row = payloads[digest]
                    if row is None:
                        skipped['unsupportedOrInvalidImage'] += 1
                        continue
                    if not row['models'] or row['models'][-1] != name:
                        row['models'].append(name)
                        unique.append(row)
                    row['count'] += 1
                    formats[row['format']] += 1
        except (ValueError, RecursionError) as exc:
            raise ValueError(f'{file}: {exc}') from exc
        models.append(dict(model=name, **_total(unique)))
    if not models:
        raise ValueError(f'No GLBs in {root}')
    valid = [row for row in payloads.values() if row]
    shared = [dict(sha256=key, models=row['models'],
                   duplicateMipBytes=(len(row['models']) - 1) * row['rgba8MipChain'])
              for key, row in payloads.items() if row and len(row['models']) > 1]
    return dict(units='bytes', models=len(models), formats=dict(formats), skipped=dict(skipped),
                perImage=_total(valid, lambda row: row['count']),
                distinctPerModel=_total(valid, lambda row: len(row['models'])),
                distinctOverall=_total(valid), duplicates=sum(formats.values()) - len(valid),
                sharedImages=len(shared),
                largestModels=nlargest(top, models, key=lambda row: row['rgba8MipChain']),
                mostSharedBytes=nlargest(top, shared, key=lambda row: row['duplicateMipBytes']))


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

"""Read-only S6 monster audit. Never writes a new format to the game cache.

Compare each isolated payload with reversible XOR and signed delta filters on
its translation and rotation tables. Count the mode tag, keep unprofitable
bodies as-is, and count identical image URLs once across the selected models.
Sizes exclude catalogs and transport headers. This is not a timing benchmark.
"""
import argparse
import gzip
import json
from pathlib import Path
import re
import struct

import asset_refs
import model_codec as codec
import models


def predict(rows, width, mode, inverse=False):
    """Treat each component as an opaque little-endian word, including NaNs."""
    previous = [0] * (width // 4)
    result = bytearray(len(rows))
    for i, (word,) in enumerate(struct.iter_unpack('<I', rows)):
        slot = i % len(previous)
        before = previous[slot]
        if mode == 1:
            value = word ^ before
        elif inverse:
            value = (before + ((word >> 1) ^ -(word & 1))) & 0xffffffff
        else:
            delta = (word - before) & 0xffffffff
            value = ((delta << 1) ^ -(delta >> 31)) & 0xffffffff
        previous[slot] = value if inverse else word
        struct.pack_into('<I', result, 4 * i, value)
    return bytes(result)


def unplane(data, width, unit):
    rows = bytearray(len(data))
    span = len(data) // width * unit
    for i in range(width):
        start = i // unit * span
        rows[i::width] = data[start + i % unit:start + span:unit]
    return bytes(rows)


def transform(original, widths, inverse_tag=None):
    """Keep the selected dictionary and IDs, filtering only its data rows."""
    pos = 4 + struct.unpack_from('<I', original)[0]
    layouts, _, _ = json.loads(original[4:pos])
    tagged = 0
    filtered = bytearray(original)
    for layout in layouts:
        width, count, unique, unit = layout[:4]
        if unique:
            pos += count * (2 if unique > 255 else 1)
        size = (unique or count) * width
        if len(layout) == 5:  # mesh XYZ dictionary
            size += (layout[4] - unique) * 12 + unique * (2 if layout[4] > 255 else 1)
        end = pos + size
        if width in widths and inverse_tag is not None:
            mode = (inverse_tag >> (0 if width == 12 else 2)) & 3
            if mode:
                rows = predict(unplane(original[pos:end], width, 1), width, mode, True)
                reorder = {1: codec.planes, 4: codec.word_planes}
                filtered[pos:end] = reorder[unit](rows, width) if unit in reorder else rows
        elif width in widths:
            rows = unplane(original[pos:end], width, unit)
            choices = [original[pos:end]]
            for mode in (1, 2):
                data = codec.planes(predict(rows, width, mode), width)
                if predict(unplane(data, width, 1), width, mode, True) != rows:
                    raise ValueError('Non-reversible animation transform')
                choices.append(data)
            best = min(range(3), key=lambda i: len(codec.pack_stream(choices[i])))
            if best:
                tagged |= best << (0 if width == 12 else 2)
                filtered[pos:end] = choices[best]
        pos = end
    return tagged, filtered


def trial(body, widths):
    original = gzip.decompress(body)
    tag, filtered = transform(original, widths)
    if not tag:
        return body
    candidate = codec.pack_stream(bytes([tag]) + filtered)
    recovered = gzip.decompress(candidate)
    _, decoded = transform(recovered[1:], widths, recovered[0])
    if decoded != original:
        raise ValueError('Failed to recover the original model body')
    return min(body, candidate, key=len)


def sample(folder, count):
    paths = []
    for path in folder.iterdir():
        if re.fullmatch(r'Monster[0-9]+\.glb', path.name):
            if path.is_symlink() or not path.is_file() or not 28 <= path.stat().st_size <= codec.MAX_MODEL:
                raise ValueError(f'Invalid model input: {path}')
            paths.append(path)
    paths.sort(key=lambda p: (p.stat().st_size, p.name))
    if not paths or not 0 <= count <= len(paths):
        raise ValueError(f'Expected 1 to {len(paths)} numbered Monster GLBs or 0 for all.')
    if not count:
        return paths
    return [paths[(2 * i + 1) * len(paths) // (2 * count)] for i in range(count)]


def audit(paths):
    costs, images, tested = {}, {}, 0
    files = []
    for path in paths:
        with path.open('rb') as stream:
            doc, _ = asset_refs._document(stream, True)
            stream.seek(0)
            raw = stream.read()
        files.append(path.name)
        entry = models.isolated_model(raw, models.digest(raw))
        if not entry:
            cost = len(gzip.compress(raw, compresslevel=9, mtime=0))
            costs[path.name] = cost, cost
            continue
        _, body, recipe = entry
        for _, size, key in recipe.parts:
            images[key] = size
        identity = models.digest(body)
        choice = body
        if isinstance(recipe[1], list):
            # Do not include interleaved vertex views of a matching width.
            widths = {12, 16} - {v.get('byteStride') for v in doc.get('bufferViews', [])}
            if doc.get('animations') and widths:
                choice = trial(body, widths)
                tested += 1
        costs[identity] = len(body), len(choice)
    images = sum(images.values())
    baseline = images + sum(a for a, _ in costs.values())
    candidate = images + sum(b for _, b in costs.values())
    if not baseline:
        raise ValueError('Expected at least one model')
    return dict(files=files, tested=tested, imageBytes=images, isolatedBytes=baseline,
                trialBytes=candidate, savedBytes=baseline - candidate,
                savedPercent=round((baseline - candidate) * 100 / baseline, 3))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', nargs='?', type=Path,
                        default=Path(__file__).resolve().parent / 'runtime/client/public/game-assets/Monster')
    parser.add_argument('--sample', type=int, default=12, help='midpoints of size strata, 0 for all')
    args = parser.parse_args()
    try:
        print(json.dumps(audit(sample(args.folder, args.sample)), indent=2))
    except (ValueError, OSError) as exc:
        parser.exit(1, f'{exc}\n')

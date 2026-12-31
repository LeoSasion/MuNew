"""Precompute the exact grass texture consumed by terrainGrassCards.ts."""
import base64
import json
from pathlib import Path
import re
import stat
import struct
from typing import Optional

SLOTS = 3
ROWS = 64
RGB = struct.Struct('<3f')


def _rows(raw):
    # decodeTGA accepts uncompressed 24/32-bit BGR(A) behind the OZT wrapper.
    if len(raw) < 22 or raw[5:7] != b'\0\2' or raw[20] not in (24, 32):
        return None
    width, height = struct.unpack_from('<HH', raw, 16)
    depth, start = raw[20] // 8, 22 + raw[4]
    stride = width * depth
    if not width or not height or start + stride * height > len(raw):
        return None

    src = []
    for y in range(height):
        begin = start + (y if raw[21] & 32 else height - 1 - y) * stride
        weight = red = green = blue = 0.0
        for i in range(begin, begin + stride, depth):
            alpha = raw[i + 3] if depth == 4 else 255
            if alpha < 8:
                continue
            w = alpha / 255
            weight += w
            red += raw[i + 2] * w
            green += raw[i + 1] * w
            blue += raw[i] * w

        # JS stores the averages in Float32Array before truncating to Uint8.
        rgb = None
        if weight:
            floats = RGB.pack(red / weight, green / weight, blue / weight)
            rgb = bytes(map(int, RGB.unpack(floats)))
        src.append(rgb)

    # Sample root to tip, stretching only the band occupied by the tufts.
    occupied = [i for i, row in enumerate(src) if row is not None]
    if not occupied:
        return [bytes(3)] * ROWS
    top, bottom = occupied[0], occupied[-1]
    return [src[int(bottom - r / (ROWS - 1) * (bottom - top) + 0.5)] or bytes(3)
            for r in range(ROWS)]


# Missing converted cards at the pinned revision. Only these slots may
# borrow their unconverted S6 files. Never resurrect a removed public original.
SUPPLEMENTS = {
    f'World{world}/TileGrass0{slot}.OZT'
    for slots, worlds in [
        ('23', (1,)), ('13', (25, 57, 65)), ('12', (31, 38, 69, 81, 82)),
        ('1', (32, 42, 64, 67)), ('123', (35, 58, 59, 63, 66, 70, 71, 72, 73, 78, 79, 80)),
    ]
    for world in worlds for slot in slots
}


def independent_card(folder, exclude):
    for slot in range(1, SLOTS + 1):
        path = f'{folder.name}/TileGrass0{slot}.OZT'
        if 'game-assets/' + path in exclude or (path in SUPPLEMENTS and 'Data/' + path in exclude):
            return True
    return False


def grass_ramp(folder: Path) -> Optional[str]:
    """Return base64 RGBA, '' for no cards, or None to keep the original loader."""
    data = bytearray(ROWS * SLOTS * 4)
    try:
        if any(p.is_symlink() for p in reversed(folder.parents)):
            return None
        if not stat.S_ISDIR(folder.lstat().st_mode):
            return None
        for slot in range(SLOTS):
            card = folder / f'TileGrass0{slot + 1}.OZT'
            try:
                info = card.lstat()
            except FileNotFoundError:
                rel = f'{folder.name}/{card.name}'
                if rel not in SUPPLEMENTS or folder.parent.parts[-2:] != ('public', 'game-assets'):
                    continue
                source = folder.parents[2] / 'Data'
                if source.is_symlink() or (source / folder.name).is_symlink():
                    return None
                card = source / rel
                try:
                    info = card.lstat()
                except FileNotFoundError:
                    continue
            if not stat.S_ISREG(info.st_mode) or info.st_size > 16 * 1024 * 1024:
                return None
            rows = _rows(card.read_bytes())
            if rows is None:
                return None
            for r, rgb in enumerate(rows):
                i = (r * SLOTS + slot) * 4
                data[i:i+4] = rgb + b'\xff'
    except OSError:
        return None
    return base64.b64encode(data).decode('ascii') if any(data) else ''


def grass_table(root: Path, *, exclude=frozenset()):
    """Bake only the RGB columns that exist. An omitted world must probe its original cards."""
    table = {}
    if any(p.is_symlink() for p in (root, *root.parents)):
        return table
    for folder in sorted(root.glob('World*')):
        if not re.fullmatch(r'World[1-9][0-9]{0,3}', folder.name):
            continue
        if independent_card(folder, exclude):
            continue
        ramp = grass_ramp(folder)
        if ramp is None:
            continue
        data = base64.b64decode(ramp)
        columns = []
        if data:
            for slot in range(SLOTS):
                # Each occupied slot always has alpha 255, including black rows.
                start = slot * 4
                rgb = b''.join(data[i:i+3] for i in range(start, len(data), SLOTS * 4))
                columns.append(base64.b64encode(rgb).decode('ascii') if data[start + 3] else '')
        table[folder.name[5:]] = columns
    return table


def bake_grass(root, template, output, *, exclude=frozenset()):
    """Generate a local module in the preparation staging directory, never in the source repo."""
    marker = '/* local grass */ {}'
    source = template.read_text(encoding='utf8')
    if source.count(marker) != 1:
        raise ValueError('Missing local grass table marker')
    # Keep one copy per reduced column, including when many maps use the same art.
    palette, worlds = {}, {}
    for key, slots in grass_table(root, exclude=exclude).items():
        worlds[key] = [palette.setdefault(rgb, len(palette)) if rgb else -1 for rgb in slots]
    table = json.dumps(dict(palette=list(palette), worlds=worlds), separators=(',', ':'))
    # Bound unconditional startup cost even in heavily customised data trees.
    if len(table) > 16 * 1024:
        table = '{}'
    output.write_text(source.replace(marker, table), encoding='utf8')

"""Precompute the exact grass texture consumed by terrainGrassCards.ts."""
import base64
from pathlib import Path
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

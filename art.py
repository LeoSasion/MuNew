"""Generate local, lossless PNGs for the default S6 UI and minimaps."""
import hashlib
import json
from pathlib import Path
import struct
import zlib


def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def png(raw):
    # 4-byte OZT wrapper followed by a true-colour TGA, like decodeTGA().
    if len(raw) < 22 or raw[5:7] != b"\0\2" or raw[20] not in (24, 32):
        return
    w, h = struct.unpack_from("<HH", raw, 16)
    depth, start = raw[20] // 8, 22 + raw[4]
    stride = w * depth
    if not (w and h) or start + stride * h > len(raw):
        return
    lines = bytearray()
    for y in range(h):
        i = start + (y if raw[21] & 32 else h - 1 - y) * stride
        row = bytearray(raw[i:i+stride])
        row[0::depth], row[2::depth] = row[2::depth], row[0::depth]
        lines.append(0)
        lines.extend(row)
    header = struct.pack(">IIBBBBB", w, h, 8, 6 if depth == 4 else 2, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) +
            chunk(b"IDAT", zlib.compress(lines, 6)) + chunk(b"IEND", b""))


def pack_art(client):
    root = Path(client) / "Data"
    dest = Path(client) / "public/munew-sprites"
    dest.mkdir(exist_ok=True, parents=True)
    entries = {}
    sources = list((root / "Interface").rglob("*")) + list(root.glob("World*/mini_map.OZT"))
    for file in sorted(sources):
        if file.suffix.lower() != ".ozt" or not file.is_file():
            continue
        raw = file.read_bytes()
        data = png(raw)
        if data and len(data) < len(raw):
            name = hashlib.sha256(data).hexdigest()[:24] + ".png"
            entries[file.relative_to(root).as_posix().lower()] = name
            if not (dest / name).exists() or (dest / name).read_bytes() != data:
                (dest / name).write_bytes(data)
    temp = dest / "index.tmp"
    temp.write_text(json.dumps(entries, separators=(",", ":")), encoding="utf8")
    temp.replace(dest / "index.json")

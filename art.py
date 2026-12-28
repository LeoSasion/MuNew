"""Generate local, lossless sprites for the default S6 UI and minimaps."""
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
import struct
from tempfile import TemporaryDirectory
import zlib

try:
    from PIL import Image
except ImportError:
    Image = None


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


def smallest(data):
    # Keep the dependency optional and leave tiny sheets on the fast PNG path.
    if Image and len(data) >= 16384:
        try:
            encoded = BytesIO()
            with Image.open(BytesIO(data)) as image:
                image.save(encoded, 'WEBP', lossless=True, exact=True, method=3)
                if encoded.tell() < len(data):
                    # Older codecs can discard RGB under zero alpha. Check every channel.
                    encoded.seek(0)
                    with Image.open(encoded) as decoded:
                        if decoded.size == image.size and decoded.convert('RGBA').tobytes() == image.convert('RGBA').tobytes():
                            return encoded.getvalue(), '.webp'
        except (OSError, KeyError, ValueError, ImportError):
            pass
    return data, '.png'


def read_index(path):
    try:
        index = json.loads(path.read_text(encoding="utf8"))
        return index if isinstance(index, dict) else {}
    except (OSError, ValueError):
        return {}


def generated(dest, name):
    if not isinstance(name, str) or not re.fullmatch(r"[a-f0-9]{24}\.(png|webp)", name):
        return False
    path = dest / name
    return path.is_file() and not path.is_symlink() and hashlib.sha256(path.read_bytes()).hexdigest()[:24] == name[:24]


def pack_art(client):
    root = Path(client) / "Data"
    dest = Path(client) / "public/munew-sprites"
    dest.mkdir(exist_ok=True, parents=True)
    index = dest / "index.json"
    cache = Path(client) / ".git/munew-art.json"
    previous = read_index(index)
    fingerprints = read_index(cache)
    codec = getattr(Image, "__version__", "png")
    current = {}
    entries = {}
    sources = list((root / "Interface").rglob("*")) + list(root.glob("World*/mini_map.OZT"))
    for file in sorted(sources):
        if file.suffix.lower() != ".ozt" or not file.is_file():
            continue
        raw = file.read_bytes()
        key = file.relative_to(root).as_posix().lower()
        signature = codec + ":" + hashlib.sha256(raw).hexdigest()
        if fingerprints.get(key) == [signature, previous.get(key)] and generated(dest, previous.get(key)):
            entries[key] = previous[key]
            current[key] = fingerprints[key]
            continue
        data = png(raw)
        if not data:
            continue
        data, extension = smallest(data)
        if len(data) < len(raw):
            name = hashlib.sha256(data).hexdigest()[:24] + extension
            entries[key] = name
            current[key] = [signature, name]
            if not (dest / name).exists() or (dest / name).read_bytes() != data:
                (dest / name).write_bytes(data)
    with TemporaryDirectory(dir=dest) as work:
        temp = Path(work) / "index.tmp"
        temp.write_text(json.dumps(entries, separators=(",", ":")), encoding="utf8")
        temp.replace(index)
    if cache.parent.is_dir():
        cache.write_text(json.dumps(current), encoding="utf8")
    # Only retire unreferenced, content-verified files from the prior manifest.
    obsolete = {name for name in previous.values() if isinstance(name, str)} - set(entries.values())
    for name in obsolete:
        if generated(dest, name):
            (dest / name).unlink(missing_ok=True)

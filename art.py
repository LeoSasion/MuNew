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

WEBP_THRESHOLD = 16384


def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def encode_png(w, h, mode, lines, palette=b""):
    header = struct.pack(">IIBBBBB", w, h, 8, mode, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + palette +
            chunk(b"IDAT", zlib.compress(lines, 6)) + chunk(b"IEND", b""))


def indexed_png(w, h, depth, lines):
    # The palette key includes every channel, even RGB under zero alpha.
    colors = {}
    indices = bytearray()
    stride = w * depth + 1
    pixel = struct.Struct(f"{depth}s")
    for i in range(0, len(lines), stride):
        indices.append(0)  # Filter type None.
        for color, in pixel.iter_unpack(lines[i+1:i+stride]):
            index = colors.setdefault(color, len(colors))
            if index == 256:
                return None
            indices.append(index)
    palette = chunk(b"PLTE", b"".join(color[:3] for color in colors))
    if depth == 4:
        alpha = bytes(color[3] for color in colors).rstrip(b"\xff")
        if alpha:
            palette += chunk(b"tRNS", alpha)
    return encode_png(w, h, 3, indices, palette)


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
    data = encode_png(w, h, 6 if depth == 4 else 2, lines)
    # Bound the Python per-pixel pass to small icons. Large sheets keep
    # their original WebP candidate, even if a palette would cross the cutoff.
    if w * h <= 128 * 128 and 128 <= len(data) < WEBP_THRESHOLD:
        indexed = indexed_png(w, h, depth, lines)
        if indexed and len(indexed) < len(data):
            return indexed
    return data


def smallest(data):
    if Image and len(data) >= 256:
        try:
            encoded = BytesIO()
            with Image.open(BytesIO(data)) as image:
                if len(data) >= WEBP_THRESHOLD:
                    image.save(encoded, 'WEBP', lossless=True, exact=True, method=3)
                    extension = '.webp'
                else:
                    # Pillow's native adaptive PNG filters help gradients.
                    image.convert('RGBA').save(encoded, 'PNG')
                    extension = '.png'
                if encoded.tell() < len(data):
                    # Older codecs can discard RGB under zero alpha. Check every channel.
                    encoded.seek(0)
                    with Image.open(encoded) as decoded:
                        if decoded.size == image.size and decoded.convert('RGBA').tobytes() == image.convert('RGBA').tobytes():
                            return encoded.getvalue(), extension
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


def publish(path, data):
    if path.is_symlink():
        raise ValueError(f"Refusing to overwrite symlink: {path}")
    if path.is_file() and path.read_bytes() == data:
        return
    with TemporaryDirectory(dir=path.parent) as work:
        temp = Path(work) / "art.tmp"
        temp.write_bytes(data)
        temp.replace(path)


def pack_sprite(dest, raw):
    data = png(raw)
    if not data:
        return None
    data, extension = smallest(data)
    if len(data) >= len(raw):
        return None
    name = hashlib.sha256(data).hexdigest()[:24] + extension
    publish(dest / name, data)
    return name


def pack_art(client):
    root = Path(client) / "Data"
    dest = Path(client) / "public/munew-sprites"
    if dest.is_symlink() or dest.parent.is_symlink():
        raise ValueError(f"Refusing to write through a symlink: {dest}")
    dest.mkdir(exist_ok=True, parents=True)
    index = dest / "index.json"
    cache = Path(client) / ".git/munew-art.json"
    previous = {name for name in read_index(index).values() if isinstance(name, str)}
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
        # Key the private build cache by content so aliases and renames share
        # one conversion. The public manifest remains keyed by game path.
        signature = "v2:" + codec + ":" + hashlib.sha256(raw).hexdigest()
        if signature not in current:
            name = fingerprints.get(signature)
            if not isinstance(name, str) or name not in previous or not generated(dest, name):
                name = pack_sprite(dest, raw)
            current[signature] = name
        if current[signature]:
            entries[key] = current[signature]
    publish(index, json.dumps(entries, separators=(",", ":")).encode())
    if cache.parent.is_dir():
        publish(cache, json.dumps(current, separators=(",", ":")).encode())
    # Only retire unreferenced, content-verified files from the prior manifest.
    obsolete = previous - set(entries.values())
    for name in obsolete:
        if generated(dest, name):
            (dest / name).unlink(missing_ok=True)

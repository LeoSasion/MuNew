"""Generate local, lossless sprites for the default S6 UI and minimaps."""
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
import struct
from tempfile import TemporaryDirectory
import unicodedata
import zlib

try:
    from PIL import Image, features
except ImportError:
    Image = features = None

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


def exact_premultiplication(rgba):
    # PNG and WebP decoders may round translucent edges in opposite
    # directions. Only change formats if every product is an exact byte.
    return all(a in (0, 255) or not (r*a % 255 or g*a % 255 or b*a % 255)
               for r, g, b, a in struct.iter_unpack('4B', rgba))


def smallest(data):
    """Keep the old PNG/WebP choice as a candidate, including its cache URL."""
    best = data, '.png'
    if not Image:
        return best
    try:
        with Image.open(BytesIO(data)) as source:
            image = source.convert('RGBA')
    except (OSError, KeyError, ValueError, ImportError):
        return best

    # Preserve the old candidates. Adaptive filters work well on gradients,
    # while palette icons and noisy UI sheets can benefit from WebP at any size.
    choices = []
    if len(data) >= WEBP_THRESHOLD:
        choices.append(('WEBP', dict(lossless=True, exact=True, method=3)))
    elif len(data) >= 256:
        choices.append(('PNG', {}))
    rgba = image.tobytes()

    def trials():
        # Finish the old selection first. Only search within its format if
        # switching decoders might change premultiplied alpha rounding.
        yield from choices
        if best[1] == '.webp' or exact_premultiplication(rgba):
            method = 5 if image.width * image.height <= 256 * 256 else 4
            yield 'WEBP', dict(lossless=True, exact=True, method=method)
        elif len(data) < WEBP_THRESHOLD:
            yield 'PNG', dict(compress_level=9, compress_type=zlib.Z_DEFAULT_STRATEGY)
            yield 'PNG', dict(optimize=True)
            yield 'PNG', dict(compress_level=9, compress_type=zlib.Z_RLE)

    for codec, options in trials():
        try:
            encoded = BytesIO()
            image.save(encoded, codec, **options)
            if encoded.tell() >= len(best[0]):
                continue
            # Older codecs can discard RGB under zero alpha.
            encoded.seek(0)
            with Image.open(encoded) as decoded:
                if decoded.size == image.size and decoded.convert('RGBA').tobytes() == rgba:
                    best = encoded.getvalue(), '.' + codec.lower()
        except (OSError, KeyError, ValueError, ImportError):
            # Failed trials must not discard a previously verified candidate.
            continue
    return best


def digest(data):
    return hashlib.sha256(data).hexdigest()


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
    return path.is_file() and not path.is_symlink() and digest(path.read_bytes())[:24] == name[:24]


def publish(path, data):
    if path.is_symlink():
        raise ValueError(f"Refusing to overwrite symlink: {path}")
    if path.is_file() and path.read_bytes() == data:
        return
    with TemporaryDirectory(dir=path.parent) as work:
        temp = Path(work) / "art.tmp"
        temp.write_bytes(data)
        temp.replace(path)


def cache_paths(client, kind, subdir=''):
    client = Path(client)
    public = client / 'public'
    assets = public / 'game-assets'
    root, dest = assets / subdir, public / ('munew-' + kind)
    state = client / '.git' / (dest.name + '.json')
    if any(p.is_symlink() for p in (client, public, assets, root, dest, state.parent, state)):
        raise ValueError(f'Refusing to follow symlinks in the {kind} cache')
    dest.mkdir(parents=True, exist_ok=True)
    return public, root, dest, state


def finish_cache(dest, state, previous, active, allowed, *, named_chunks=False):
    """After publication only remove verified former outputs, never local edits."""
    if not state.parent.is_dir():
        return
    publish(state, json.dumps(active, sort_keys=True).encode())
    for name in previous.keys() - active.keys():
        if not re.fullmatch(allowed, name):
            continue
        path = dest / name
        if path.is_symlink() or not path.is_file():
            continue
        sha = digest(path.read_bytes())
        # Models and gear use a digest prefix in the filename. Terrain
        # catalogs and their packs require the full hash saved in state.
        verified = sha[:32] == name[:32] if named_chunks else sha == previous[name]
        if verified:
            path.unlink()


def pack_sprite(dest, raw):
    data = png(raw)
    if not data:
        return None
    data, extension = smallest(data)
    if len(data) >= len(raw):
        return None
    name = digest(data)[:24] + extension
    publish(dest / name, data)
    return name


def sprite_sources(root, exclude):
    """Validate all browser lookup keys before publishing even the first image."""
    keys, sources = {}, []
    for folder in sorted(root.glob("*")):
        interface = folder.name.lower() == "interface"
        if not interface and not folder.name.lower().startswith("world"):
            continue
        if folder.is_symlink():
            raise ValueError(f"Refusing to read sprites through a symlink: {folder}")
        if not folder.is_dir():
            continue
        for path in sorted(folder.rglob("*") if interface else folder.iterdir()):
            if not interface and path.name.lower() != "mini_map.ozt":
                continue
            if path.is_symlink():
                raise ValueError(f"Refusing to read sprites through a symlink: {path}")
            if path.suffix.lower() != ".ozt" or not path.is_file():
                continue
            name = path.relative_to(root).as_posix()
            # The loader lowercases paths. Reject equivalent Unicode spellings
            # too, including excluded files that could otherwise hit this key.
            key = name.lower()
            canonical = unicodedata.normalize("NFC", key.casefold())
            if canonical in keys:
                raise ValueError(f"Sprite key collision: {keys[canonical]} and {name}")
            keys[canonical] = name
            if "Data/" + name not in exclude:
                sources.append((path, key))
    return sources


def pack_art(client, *, exclude=frozenset()):
    root = Path(client) / "Data"
    dest = Path(client) / "public/munew-sprites"
    index = dest / "index.json"
    cache = Path(client) / ".git/munew-art.json"
    for path in (Path(client), root, dest.parent, dest, index, cache.parent, cache):
        if path.is_symlink():
            raise ValueError(f"Refusing to access sprite cache through a symlink: {path}")
    sources = sprite_sources(root, exclude)
    dest.mkdir(exist_ok=True, parents=True)
    previous = {name for name in read_index(index).values() if isinstance(name, str)}
    fingerprints = read_index(cache)
    codec = f"{Image.__version__}:{features.version('webp')}" if Image else "png"
    current = {}
    entries = {}
    for file, key in sources:
        raw = file.read_bytes()
        # Key the private build cache by content so aliases and renames share
        # one conversion. The public manifest remains keyed by game path.
        signature = "v3:" + codec + ":" + digest(raw)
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

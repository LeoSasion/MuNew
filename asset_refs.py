"""Static S6 asset references. Equal embedded images are not dependencies."""
import base64
from collections import defaultdict
import hashlib
from itertools import chain
import json
import posixpath
from pathlib import Path
import re
import stat
import struct
from urllib.parse import unquote, unquote_to_bytes

MAX_MODEL = 128 << 20
MAX_JSON = 16 << 20
MAX_SOURCE = 16 << 20
MODEL = ('.glb', '.gltf')
LEGACY = ('.ozt', '.ozj', '.ozb')
TEXTURE = LEGACY + ('.png', '.webp', '.jpg', '.jpeg', '.tga', '.ktx2', '.dds', '.bmp', '.avif', '.basis')
REFERENCED = MODEL + TEXTURE
SCRIPT = ('.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs', '.cts', '.cjs')
SCHEME = re.compile(r'^[a-zA-Z][a-zA-Z0-9+.-]*:')
# Skip comments, preserve quoted URLs and ignore interpolated templates.
TOKEN = re.compile(r'''(?<!\\)//[^\n\r]*|/\*[\s\S]*?(?:\*/|\Z)'''
                   r'''|'(?:\\.|[^'\\\r\n])*'|"(?:\\.|[^"\\\r\n])*"|`(?:\\[\s\S]|[^`\\])*`''')
IMPORT = re.compile(r'(?:\b(?:import|from)|\b(?:require|import)\s*\()\s*$')


def _checked(path):
    if any(item.is_symlink() for item in (*reversed(path.parents), path)):
        raise ValueError(f'Refusing a symlink in asset scan: {path}')
    return path


def source_path(client, name, extensions=None):
    root, *parts = name.split('/')
    if (root not in ('game-assets', 'Data') or not parts or
            any(p in ('', '.', '..') for p in parts) or
            any(c in name for c in ('\\', ':', '\0')) or
            extensions is not None and posixpath.splitext(name)[1].lower() not in extensions):
        raise ValueError(f'Invalid asset path or file type: {name}')
    base = client / 'public' if root == 'game-assets' else client
    return _checked(base / name)


def version(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _json(data):
    doc = json.loads(data.decode('utf-8-sig'))
    if not isinstance(doc, dict):
        raise ValueError('expected a glTF object')
    for field in ('images', 'buffers'):
        entries = doc.get(field, [])
        if not isinstance(entries, list) or not all(isinstance(x, dict) for x in entries):
            raise ValueError(f'invalid {field} array')
        if any('uri' in x and not isinstance(x['uri'], str) for x in entries):
            raise ValueError(f'invalid {field} URI')
    return doc


def _document(src, binary):
    size = src.seek(0, 2)
    src.seek(0)
    if not binary:
        if size > MAX_JSON:
            raise ValueError('glTF JSON too large')
        return _json(src.read(MAX_JSON + 1)), None
    if not 20 <= size <= MAX_MODEL:
        raise ValueError('truncated or oversized GLB')
    magic, version, total, length, kind = struct.unpack('<4sIII4s', src.read(20))
    if magic != b'glTF' or version != 2 or total != size or kind != b'JSON':
        raise ValueError('invalid GLB header or file length')
    if not 0 < length <= min(size - 20, MAX_JSON) or length % 4:
        raise ValueError('invalid GLB JSON chunk bounds')
    doc = _json(src.read(length))
    blob = None
    # Additional chunks are permitted, even if the optimizer cannot encode them.
    while src.tell() < size:
        if size - src.tell() < 8:
            raise ValueError('truncated GLB chunk header')
        n, kind = struct.unpack('<I4s', src.read(8))
        if n % 4 or n > size - src.tell() or kind == b'JSON':
            raise ValueError('invalid GLB chunk bounds')
        if kind == b'BIN\0':
            if blob is not None:
                raise ValueError('multiple GLB binary chunks')
            blob = src.tell(), n
        src.seek(n, 1)
    return doc, blob


def _models(client, paths, visit):
    for name in sorted(p for p in paths if p.lower().endswith(MODEL)):
        path = source_path(client, name)
        try:
            mode = path.lstat().st_mode
        except FileNotFoundError:
            continue  # A baseline can also contain removed models.
        if not stat.S_ISREG(mode):
            raise ValueError(f'Not a regular model file: {name}')
        try:
            with path.open('rb') as src:
                data = visit(name, src)
            yield name, data
        except (ValueError, OSError, struct.error, RecursionError) as exc:
            raise ValueError(f'Cannot scan {name}: {exc}') from exc


def _relative(uri):
    if not uri or SCHEME.match(uri) or uri.startswith('/'):
        return
    local = unquote(uri.split('#', 1)[0].split('?', 1)[0], errors='strict')
    if local and not local.startswith('/') and not any(c in local for c in ('\\', ':', '\x00')):
        return local


def _resolve(name, uri):
    if uri and uri.startswith(('/game-assets/', '/Data/')):
        root, uri = uri[1:].split('/', 1)
        name = root + '/root'
    relative = _relative(uri)
    if not relative:
        return
    parts = name.split('/')[:-1]
    for part in relative.split('/'):
        if part == '..':
            if len(parts) == 1:
                return  # Never follow a URL outside its own resource tree.
            parts.pop()
        elif part not in ('', '.'):
            parts.append(part)
    if len(parts) > 1:
        return '/'.join(parts)


def files(root, prefix='', *, scripts=False):
    """Check ancestors once at the root, then reject links before descending."""
    def walk(folder, prefix):
        for path in sorted(folder.iterdir()):
            if scripts and (path.name.startswith('.') or path.name in ('__tests__', 'tests', 'node_modules')):
                continue
            info = path.lstat()
            if stat.S_ISLNK(info.st_mode):
                raise ValueError(f'Refusing a symlink: {path}')
            name = prefix + path.name
            if stat.S_ISDIR(info.st_mode):
                yield from walk(path, name + '/')
            else:
                yield name, path, info
    if _checked(root).exists():
        yield from walk(root, prefix)


def _script(name):
    return (name.endswith(SCRIPT) and not name.endswith('.d.ts')
            and not re.search(r'/(?:tests|__tests__|node_modules)/|\.(?:spec|test)\.', name))


def _literals(source, paths, owner):
    for match in TOKEN.finditer(source):
        token = match[0]
        if (('.' not in token and '%' not in token) or token.startswith('/')
                or '${' in token or '\\' in token or '*' in token):
            continue
        # loadGLTF accepts a leading slash.
        raw = token[1:-1].removeprefix('/').removeprefix('./')
        try:
            path = _relative(raw)
        except UnicodeError:
            continue
        if not path or not path.lower().endswith(REFERENCED):
            continue
        if any(p in ('', '.', '..') for p in path.split('/')):
            continue
        before = source[max(0, match.start()-128):match.start()].rstrip()
        if IMPORT.search(before) or before.endswith('+') or source[match.end():match.end()+128].lstrip().startswith('+'):
            continue
        if path.startswith(('game-assets/', 'Data/')) or (path.startswith(('items/', 'packs/')) and path in paths):
            yield path
        elif path == 'player.glb':
            yield 'game-assets/Player/player.glb'
        elif '/' not in path:
            # Only assume bare file names refer to the UI where the client
            # has that convention. 'TerrainLight.OZJ' alone is not a UI path.
            target = 'Data/Interface/' + path
            if (path.lower().endswith(LEGACY) and path[0] != '.' and
                    (target in paths or owner.endswith('/spriteDemand.ts') or
                     re.search(r'\b(?:load|peek|warm)InterfaceSprite\s*\($', before))):
                yield target
        elif path.split('/')[0] not in ('game-assets-v097d', 'Data-v097d', 'items', 'packs') and not path.startswith('munew-'):
            game, data = 'game-assets/' + path, 'Data/' + path
            if game in paths or data in paths:
                yield from (p for p in (game, data) if p in paths)
            elif path.lower().endswith(LEGACY) or path.startswith(('Interface/', 'Local/', 'PBR/')):
                yield data
            else:
                yield game


def _sorted(groups):
    return {key: sorted(groups[key]) for key in sorted(groups)}


def links(owner, src):
    doc, _ = _document(src, owner.lower().endswith('.glb'))
    return tuple(target for field in ('images', 'buffers') for item in doc.get(field, [])
                 if (target := _resolve(owner, item.get('uri'))))


def scan(client, paths, *, overlay=None, indexed=None):
    """Return exact target -> remaining source owners, even for missing targets."""
    client = Path(client)
    if not isinstance(paths, set):
        paths = set(paths)
    result = defaultdict(set)

    # Preflight has already scanned the models it just hashed. Standalone
    # callers and names from older snapshots still get a full check.
    models = indexed or {}
    remaining = (p for p in paths if p not in models)
    for owner, targets in chain(models.items(), _models(client, remaining, links)):
        for target in targets:
            result[target].add(owner)
    scripts = {name: (path, info.st_size) for name, path, info in files(client / 'src', 'src/', scripts=True)
               if stat.S_ISREG(info.st_mode) and _script(path.name)}
    # Preflight the proposed source overlay before modifying the checkout.
    for name, path in (overlay or {}).items():
        if name.startswith('src/') and _script(name):
            scripts[name] = _checked(path), path.stat().st_size
    for owner, (path, size) in sorted(scripts.items()):
        if size > MAX_SOURCE:
            raise ValueError(f'Source file too large: {path}')
        try:
            with path.open('rb') as src:
                data = src.read(size + 1)
            if len(data) != size:
                raise ValueError('changed during scan')
            for name in _literals(data.decode('utf-8-sig'), paths, owner):
                result[name].add(owner)
        except ValueError as exc:
            raise ValueError(f'Cannot scan {owner}: {exc}') from exc
    return _sorted(result)


def image_hashes(src, binary, *, skipped=None):
    """Yield hashes and bytes. Audits count each GLB slot but never decode URIs.
    For repeated views, return just the hash rather than retaining the payload.
    """
    doc, blob = _document(src, binary)
    views, seen, budget = doc.get('bufferViews', []), {}, MAX_MODEL
    for image in doc.get('images', []):
        uri = image.get('uri', '')
        inline = uri[:5].lower() == 'data:'
        if skipped is not None and 'uri' in image:
            skipped['dataURI' if inline else 'externalURI'] += 1
            continue
        if inline:
            header, sep, data = uri.partition(',')
            if not sep:
                raise ValueError('invalid image data URI')
            raw = unquote_to_bytes(data)
            if header.lower().endswith(';base64'):
                raw = base64.b64decode(raw, validate=True)
            yield hashlib.sha256(raw).hexdigest(), raw
            continue
        if skipped is None and (not blob or 'bufferView' not in image):
            continue
        i = image.get('bufferView')
        if type(i) is not int or not isinstance(views, list) or not 0 <= i < len(views):
            raise ValueError('invalid image bufferView')
        view = views[i]
        if not isinstance(view, dict) or (skipped is not None and type(view.get('buffer')) is not int):
            raise ValueError('invalid image buffer')
        if not blob or view.get('buffer') != 0:
            if skipped is not None:
                skipped['nonEmbeddedBuffer'] += 1
            continue
        offset, length = view.get('byteOffset', 0), view.get('byteLength')
        key = offset, length
        if (type(offset) is not int or type(length) is not int or
                not 0 <= offset <= blob[1] - length or length <= 0):
            raise ValueError('invalid embedded image bounds')
        if skipped is None and key in seen:
            continue
        budget -= length
        if budget < 0:
            raise ValueError('too many overlapping image views')
        if key in seen:
            yield seen[key], None
            continue
        src.seek(blob[0] + offset)
        raw = src.read(length)
        if len(raw) != length:
            raise ValueError('truncated embedded image')
        seen[key] = hashlib.sha256(raw).hexdigest()
        yield seen[key], raw


def embedded(client, paths):
    """Return embedded image SHA-256 -> models, without inferring a file link."""
    result = defaultdict(set)

    def hashes(owner, src):
        return {key for key, _ in image_hashes(src, owner.lower().endswith('.glb'))}

    for owner, keys in _models(Path(client), set(paths), hashes):
        for key in keys:
            result[key].add(owner)
    return _sorted(result)

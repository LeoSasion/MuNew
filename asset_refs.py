"""Static S6 asset references. Equal embedded images are not dependencies."""
import base64
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import re
import struct
from urllib.parse import unquote, unquote_to_bytes

MAX_MODEL = 128 << 20
MAX_JSON = 16 << 20
MAX_SOURCE = 16 << 20
MODEL = ('.glb', '.gltf')
LEGACY = ('.ozt', '.ozj', '.ozb')
TEXTURE = LEGACY + ('.png', '.webp', '.jpg', '.jpeg', '.tga', '.ktx2', '.dds', '.bmp', '.avif', '.basis')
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
    for name in sorted(paths):
        if not name.lower().endswith(MODEL):
            continue
        root, *rest = name.split('/')
        if (root not in ('Data', 'game-assets') or not rest or '\\' in name or ':' in name
                or any(p in ('', '.', '..') for p in rest)):
            raise ValueError(f'Invalid model path: {name}')
        path = _checked((client / 'public' if root == 'game-assets' else client) / name)
        if not path.exists():
            continue  # A baseline can also contain removed models.
        if not path.is_file():
            raise ValueError(f'Not a regular model file: {name}')
        try:
            with path.open('rb') as src:
                doc, blob = _document(src, name.lower().endswith('.glb'))
                visit(name, doc, src, blob)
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


def _scripts(directory):
    if not _checked(directory).is_dir():
        return
    for file in sorted(directory.iterdir()):
        if file.name.startswith('.') or file.name in ('__tests__', 'tests', 'node_modules'):
            continue
        if _checked(file).is_dir():
            yield from _scripts(file)
        elif (file.is_file() and file.suffix in SCRIPT and not file.name.endswith('.d.ts')
              and not re.search(r'\.(?:spec|test)\.', file.name)):
            yield file


def _literals(source, paths, owner):
    for match in TOKEN.finditer(source):
        token = match[0]
        if token.startswith('/') or '${' in token or '\\' in token or '*' in token:
            continue
        raw = token[1:-1]
        if raw.startswith('/'):
            raw = raw[1:]  # loadGLTF also accepts a leading slash.
        if raw.startswith('./'):
            raw = raw[2:]
        if not raw or raw.startswith('/') or SCHEME.match(raw):
            continue
        try:
            path = _relative(raw)
        except UnicodeError:
            continue
        if not path or not path.lower().endswith(MODEL + TEXTURE):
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


def scan(client, paths, *, overlay=None):
    """Return exact target -> remaining source owners, even for missing targets."""
    client, paths = Path(client), set(paths)
    result = defaultdict(set)

    def visit(owner, doc, src, blob):
        for field in ('images', 'buffers'):
            for item in doc.get(field, []):
                name = _resolve(owner, item.get('uri'))
                if name:
                    result[name].add(owner)

    _models(client, paths, visit)
    scripts = {path.relative_to(client).as_posix(): path for path in _scripts(client / 'src')}
    # Preflight the proposed source overlay before modifying the checkout.
    for name, path in (overlay or {}).items():
        if (name.startswith('src/') and name.endswith(SCRIPT) and not name.endswith('.d.ts')
                and not re.search(r'/(?:tests|__tests__|node_modules)/|\.(?:spec|test)\.', name)):
            scripts[name] = _checked(path)
    for owner, path in sorted(scripts.items()):
        size = path.stat().st_size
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


def embedded(client, paths):
    """Return embedded image SHA-256 -> models, without inferring a file link."""
    result = defaultdict(set)

    def visit(owner, doc, src, blob):
        seen, budget = set(), MAX_MODEL
        views = doc.get('bufferViews', [])
        for image in doc.get('images', []):
            uri = image.get('uri', '')
            if uri[:5].lower() == 'data:':
                header, sep, data = uri.partition(',')
                if not sep:
                    raise ValueError('invalid image data URI')
                raw = unquote_to_bytes(data)
                if header.lower().endswith(';base64'):
                    raw = base64.b64decode(raw, validate=True)
            elif blob and 'bufferView' in image:
                i = image['bufferView']
                if type(i) is not int or not isinstance(views, list) or not 0 <= i < len(views):
                    raise ValueError('invalid image bufferView')
                view = views[i]
                if not isinstance(view, dict):
                    raise ValueError('invalid image bufferView')
                if view.get('buffer') != 0:
                    continue
                offset, length = view.get('byteOffset', 0), view.get('byteLength')
                if (type(offset) is not int or type(length) is not int or
                        not 0 <= offset <= blob[1] - length or length <= 0):
                    raise ValueError('invalid embedded image bounds')
                if (offset, length) in seen:
                    continue
                seen.add((offset, length))
                budget -= length
                if budget < 0:
                    raise ValueError('too many overlapping image views')
                src.seek(blob[0] + offset)
                raw = src.read(length)
                if len(raw) != length:
                    raise ValueError('truncated embedded image')
            else:
                continue
            result[hashlib.sha256(raw).hexdigest()].add(owner)

    _models(Path(client), set(paths), visit)
    return _sorted(result)

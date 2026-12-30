"""Read-only WSGI adapter for a verified, immutable compact deployment."""
import gzip
import hashlib
import mimetypes
import re
from socketserver import ThreadingMixIn
from wsgiref.simple_server import WSGIServer, make_server

from release import check

TYPES = {
    'glb': 'model/gltf-binary', 'gz': 'application/gzip', 'wasm': 'application/wasm',
    'js': 'text/javascript', 'mjs': 'text/javascript', 'json': 'application/json',
    'bin': 'application/octet-stream', 'rig': 'application/octet-stream',
}
CODE = ('.js', '.mjs', '.css', '.html', '.wasm')
MAX_CODE_FILE = 16 * 1024 * 1024
MAX_CODE_INPUT = 96 * 1024 * 1024
MAX_CODE_CACHE = 32 * 1024 * 1024


def compressed_code(assets):
    """Prepare immutable response bodies once, outside the request threads."""
    variants = {}
    budget, remaining = MAX_CODE_INPUT, MAX_CODE_CACHE
    for name, item in assets.items():
        # Only the application shell, Vite output and public JS decoders.
        # Leave game trees, catalogues and explicit .gz sidecars untouched.
        if ('/' in name and not name.startswith(('assets/', 'js/'))) or not name.lower().endswith(CODE):
            continue
        if not 1024 <= item.size <= min(MAX_CODE_FILE, budget):
            continue
        budget -= item.size
        data = gzip.compress(b''.join(chunks(item, 0, item.size)), compresslevel=6, mtime=0)
        if len(data) > remaining or 10 * len(data) > 9 * item.size:
            continue
        remaining -= len(data)
        variants[name] = data, hashlib.sha256(data).hexdigest()
    return variants


def encoding(header):
    """Prefer gzip when offered, respecting explicit exclusions and preferences."""
    weights = {}
    for field in header.lower().split(','):
        token, sep, params = field.partition(';')
        token = token.strip()
        if token not in ('gzip', 'identity', '*'):
            continue
        weight = 1
        if sep:
            q = re.fullmatch(r'q\s*=\s*(0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?)', params.strip())
            weight = float(q[1]) if q else 0
        weights[token] = weight
    zipped = weights.get('gzip', weights.get('*', 0))
    if zipped > 0 and zipped >= weights.get('identity', 0):
        return 'gzip'
    if weights.get('identity', weights.get('*', 1)) > 0:
        return 'identity'
    return None


def interval(header, size):
    """Single HTTP byte range as [start, stop). Ignore unsupported multi-ranges."""
    match = re.fullmatch(r'bytes=([0-9]{0,20})-([0-9]{0,20})', header)
    if not match or not any(match.groups()):
        return
    first, last = match.groups()
    start = int(first) if first else max(0, size - int(last))
    stop = min(size, int(last) + 1) if first and last else size
    return start, stop


def chunks(item, start, length):
    with item.open() as src:
        if start:
            src.seek(item.offset + start)
        while length:
            block = src.read(min(length, 128 * 1024))
            check(block, 'Truncated compact asset')
            yield block
            length -= len(block)


def application(assets):
    """Expose only the original URLs. No request path is opened on disk."""
    variants = compressed_code(assets)

    def handle(env, respond):
        def error(status, extra=()):
            respond(status, [*extra, ('Content-Type', 'text/plain; charset=utf-8'), ('Content-Length', '0')])
            return []

        method = env['REQUEST_METHOD']
        if method not in ('GET', 'HEAD'):
            return error('405 Method Not Allowed', [('Allow', 'GET, HEAD')])
        # WSGI exposes the unquoted URL bytes as ISO-8859-1 text.
        try:
            path = env.get('PATH_INFO', '').encode('latin1').decode('utf8')
        except UnicodeError:
            return error('400 Bad Request')
        name = path.removeprefix('/')
        if name not in assets and name in ('', 'offline', 'online'):
            name = 'index.html'
        item = assets.get(name)
        if item is None:
            return error('404 Not Found')

        body, digest, size = None, item.sha, item.size
        headers = [('Cache-Control', 'no-cache'), ('Accept-Ranges', 'bytes')]
        if name in variants:
            headers.append(('Vary', 'Accept-Encoding'))
            # All byte offsets in the updater refer to the original file.
            if 'HTTP_RANGE' not in env:
                choice = encoding(env.get('HTTP_ACCEPT_ENCODING', ''))
                if choice is None:
                    return error('406 Not Acceptable', headers)
                if choice == 'gzip':
                    body, digest = variants[name]
                    size = len(body)
                    headers.append(('Content-Encoding', 'gzip'))
        etag = f'"{digest}"'
        headers.append(('ETag', etag))
        if env.get('HTTP_IF_NONE_MATCH') in (etag, '*'):
            respond('304 Not Modified', [*headers, ('Content-Length', str(size))])
            return []

        status, start, stop = '200 OK', 0, size
        if method == 'GET' and env.get('HTTP_IF_RANGE', etag) == etag:
            span = interval(env.get('HTTP_RANGE', ''), size)
            if span:
                start, stop = span
                if start >= stop:
                    headers.append(('Content-Range', f'bytes */{size}'))
                    return error('416 Range Not Satisfiable', headers)
                status = '206 Partial Content'
                headers.append(('Content-Range', f'bytes {start}-{stop-1}/{size}'))

        # Never set Content-Encoding on .gz URLs. The downloader hashes and
        # patches the exact file, and the client handles decompression.
        ext = name.rpartition('.')[2].lower()
        mime = TYPES.get(ext) or mimetypes.guess_type('file.' + ext)[0] or 'application/octet-stream'
        headers.extend([('Content-Type', mime), ('Content-Length', str(stop - start))])
        respond(status, headers)
        if method == 'HEAD':
            return []
        return [body] if body is not None else chunks(item, start, stop - start)

    return handle


def serve(assets, port):
    class LocalServer(ThreadingMixIn, WSGIServer):
        daemon_threads = True

    check(0 <= port <= 65535, 'Invalid port')
    with make_server('127.0.0.1', port, application(assets), server_class=LocalServer) as server:
        print(f'Local preview: http://127.0.0.1:{server.server_port}/', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass

"""Reversible deployments and the read-only HTTP adapter, with synthetic data."""
import base64
import gzip
import hashlib
import json
from pathlib import Path
import random
import tempfile
import unittest
from unittest.mock import patch
from wsgiref.util import setup_testing_defaults
from wsgiref.validate import validator

import compact
import compact_http
import release
from release import inventory
from tests.test_models import glb


class CompactTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name).resolve()
        self.root, self.out, self.full = base / 'dist', base / 'compact', base / 'full'
        (self.root / 'empty').mkdir(parents=True)
        (self.root / 'game-assets/Monster').mkdir(parents=True)
        self.model = 'game-assets/Monster/测试 1.glb'
        self.image = random.Random(105).randbytes(48001)
        raw = glb(b'small', self.image, b'tail after image', label='model')
        for name, data in {
            'index.html': b'<!doctype html>test',
            'sw.js': b'// service worker',
            'empty.txt': b'',
            'zero.bin': b'',
            'copy.glb': raw,
            self.model: raw,
            self.model + '.gz': gzip.compress(raw, compresslevel=2, mtime=105),
            'item.img': self.image,
            'tile.ozt': b'head' + self.image + b'pixel',
            'tile.ozt.gz': gzip.compress(b'head' + self.image + b'pixel', mtime=0),
            'tile.tga': self.image + b'pixel',
            'data.obj': b'custom data',
            'data.obj.gz': gzip.compress(b'other bytes', mtime=0),
            'data.att': b'map',
            'data.att.gz': b'not gzip',
        }.items():
            (self.root / name).write_bytes(data)

    def build(self):
        compact.pack(self.root, self.out)
        self.dirs, self.assets = compact.load(self.out)
        self.app = validator(compact_http.application(self.assets))

    def request(self, name, method='GET', **env):
        result = []
        path = ('/' + name).encode('utf8').decode('latin1')
        request = dict(REQUEST_METHOD=method, PATH_INFO=path, SCRIPT_NAME='', QUERY_STRING='', **env)
        setup_testing_defaults(request)
        response = self.app(request, lambda status, headers: result.extend((int(status[:3]), dict(headers))))
        try:
            return result[0], result[1], b''.join(response)
        finally:
            response.close()

    def test_stop_after_last_image_match_and_ignore_unrelated_view_sizes(self):
        image = self.image
        first = self.root / 'a.glb'
        first.write_bytes(glb(image, buffers=(b'm' * 9000,)))
        seen, hashes = [], []
        scan, digest = release.model_views, release.hashlib.sha256

        def track(root, name, *args, **kwargs):
            seen.append(name)
            yield from scan(root, name, *args, **kwargs)

        def count(data=b''):
            if isinstance(data, memoryview):
                hashes.append(len(data))
            return digest(data)

        with patch.object(release, 'model_views', track), patch.object(release.hashlib, 'sha256', count):
            self.build()
        self.assertEqual(seen, ['a.glb'])
        self.assertEqual(hashes, [len(image)])
        self.assertEqual(self.assets['item.img'].path, self.assets['a.glb'].path)
        compact.unpack(self.out, self.full)
        self.assertEqual(inventory(self.full), inventory(self.root))

    def test_compact_keeps_non_image_view_matches_and_literal_misses(self):
        (self.root / 'a.glb').write_bytes(glb(buffers=(self.image,)))
        (self.root / 'missing.img').write_bytes(b'q' * len(self.image))
        self.build()
        self.assertEqual(self.assets['item.img'].path, self.assets['a.glb'].path)
        self.assertFalse(self.assets['missing.img'].section)

    def test_one_physical_folder_for_many_distinct_assets(self):
        folder = self.root / 'items'
        folder.mkdir()
        for i in range(32):
            (folder / f'{i}.png').write_bytes(f'png {i}'.encode())
        created = []
        mkdir = Path.mkdir

        def watch(path, *args, **kwargs):
            if path == self.out / 'files/items':
                created.append(path)
            mkdir(path, *args, **kwargs)

        with patch.object(Path, 'mkdir', watch):
            compact.pack(self.root, self.out)
        self.assertEqual(len(created), 1)
        self.assertEqual(inventory(created[0]), inventory(folder))

    def test_roundtrip_preserves_payloads_empty_dirs_and_stale_sidecars(self):
        original = inventory(self.root)
        self.build()
        self.assertTrue(self.assets['item.img'].section)
        self.assertEqual(self.assets[self.model].path, self.assets['copy.glb'].path)
        self.assertTrue(self.assets['tile.tga'].compressed)
        for name in ['copy.glb', self.model, 'item.img', 'tile.ozt', 'tile.tga']:
            self.assertFalse((self.out / 'files' / name).exists())
        for name in ['data.obj', 'data.obj.gz', 'data.att', 'data.att.gz', self.model + '.gz']:
            self.assertTrue((self.out / 'files' / name).is_file())
        compact.unpack(self.out, self.full)
        self.assertEqual(inventory(self.full), original)
        self.assertEqual(inventory(self.root), original)
        self.assertLess(sum(n for n, _ in inventory(self.out)[0].values()),
                        sum(n for n, _ in original[0].values()))
        (self.full / 'copy.glb').write_bytes(b'user edit')
        self.assertEqual((self.full / self.model).read_bytes(), (self.root / self.model).read_bytes())

    def test_nested_gzip_keeps_a_physical_fallback(self):
        (self.root / 'a.gz').write_bytes(gzip.compress((self.root / (self.model + '.gz')).read_bytes()))
        (self.root / 'a').write_bytes((self.root / (self.model + '.gz')).read_bytes())
        self.build()
        self.assertFalse(self.assets[self.model].compressed)
        compact.unpack(self.out, self.full)
        self.assertEqual(inventory(self.full), inventory(self.root))

    def test_skip_distant_image_in_a_gzip_backed_model(self):
        with patch.object(compact, 'MAX_IMAGE_END', 256):
            self.build()
        self.assertTrue((self.out / 'files/item.img').exists())
        compact.unpack(self.out, self.full)
        self.assertEqual(inventory(self.full), inventory(self.root))

    def atlas(self, packed=True):
        # The atlas is in the opposite order to the image views in the GLB.
        tail = b'tail after image'
        raw = (self.root / self.model).read_bytes()
        data = tail + self.image
        key = hashlib.sha256(data).hexdigest()[:32]
        first = [raw.index(self.image), len(self.image), key, len(tail), len(data)]
        last = [raw.index(tail), len(tail), key, 0, len(data)]
        entries = {Path(self.model).name: [hashlib.sha256(raw).hexdigest(), 'a'*32, len(raw), [first, last]]}
        index = json.dumps(entries).encode()
        if packed:
            index = json.dumps(dict(size=len(index), gzip=base64.b64encode(gzip.compress(index)).decode())).encode()
        (self.root / 'munew-models').mkdir()
        (self.root / 'munew-models/Monster.json').write_bytes(index)
        path = f'munew-models/{key}.img'
        (self.root / path).write_bytes(data)
        return path, data

    def test_atlas_roundtrip_and_http_ranges_across_reversed_slices(self):
        path, data = self.atlas()
        self.build()
        self.assertFalse((self.out / 'files' / path).exists())
        self.assertEqual(self.assets[path].path, self.assets[self.model].path)
        self.assertTrue(self.assets[path].compressed)
        self.assertEqual(len(self.assets[path].pieces), 2)
        self.assertEqual(self.request(path)[2], data)
        for start, stop in ((0, 8), (8, 32), (20, len(data))):
            code, headers, body = self.request(path, HTTP_RANGE=f'bytes={start}-{stop-1}')
            self.assertEqual((code, body), (206, data[start:stop]))
            self.assertEqual(int(headers['Content-Length']), stop-start)
        compact.unpack(self.out, self.full)
        self.assertEqual(inventory(self.full), inventory(self.root))

    def test_atlas_alias_is_optional_for_gzip_limit_and_stale_metadata(self):
        name, data = self.atlas(packed=False)
        with patch.object(compact, 'MAX_IMAGE_END', 512):
            self.build()
        self.assertTrue((self.out / 'files' / name).exists())
        # A plausible old index cannot displace a changed file.
        replacement = data[::-1]
        (self.root / name).write_bytes(replacement)
        compact.pack(self.root, self.full)
        self.assertEqual((self.full / 'files' / name).read_bytes(), replacement)
        self.assertEqual(json.loads(gzip.decompress((self.full / compact.INDEX).read_bytes()))[0], compact.FORMAT)

    def test_reject_bad_atlas_references(self):
        name, _ = self.atlas(packed=False)
        self.build()
        path = self.out / compact.INDEX
        raw = gzip.decompress(path.read_bytes())
        for case in ('old_format', 'gap', 'overlap', 'two_models', 'offset_type', 'too_many', 'hash'):
            doc = json.loads(raw)
            self.assertEqual(doc[0], compact.ATLAS_FORMAT)
            row = next(r for r in doc[2] if r[0] == name)
            parts = row[3]
            if case == 'old_format':
                doc[0] = compact.FORMAT
            elif case == 'gap':
                parts[1][0] += 1
            elif case == 'overlap':
                parts[0][3] = parts[1][3]
            elif case == 'two_models':
                parts[1][2] = 'copy.glb'
            elif case == 'offset_type':
                parts[0][0] = False
            elif case == 'too_many':
                parts *= 33
            else:
                row[2] = 'f'*64
            path.write_bytes(gzip.compress(json.dumps(doc).encode()))
            with self.subTest(case=case), self.assertRaises(ValueError):
                compact.load(self.out)

    def test_every_url_head_etag_and_no_transport_encoding(self):
        self.build()
        for name, (size, sha) in inventory(self.root)[0].items():
            with self.subTest(name=name):
                status, headers, body = self.request(name, HTTP_ACCEPT_ENCODING='gzip')
                self.assertEqual(status, 200)
                self.assertEqual(int(headers['Content-Length']), size)
                self.assertEqual(headers['ETag'], f'"{sha}"')
                self.assertNotIn('Content-Encoding', headers)
                self.assertEqual(body, (self.root / name).read_bytes())
                self.assertEqual(self.request(name, 'HEAD'), (200, headers, b''))
                code, meta, data = self.request(name, HTTP_IF_NONE_MATCH=headers['ETag'])
                self.assertEqual((code, meta['Content-Length'], data), (304, str(size), b''))
        self.assertEqual(self.request('sw.js')[1]['Content-Type'], 'text/javascript')
        self.assertEqual(self.request(self.model)[1]['Content-Type'], 'model/gltf-binary')
        self.assertEqual(self.request(self.model + '.gz')[1]['Content-Type'], 'application/gzip')

    def test_code_negotiates_once_with_distinct_cache_validators(self):
        raw = b'const app = "munew";\n' * 300
        (self.root / 'index.html').write_bytes(raw)
        self.build()
        opts = {'HTTP_ACCEPT_ENCODING': 'br, GZip; q=0.8'}
        with patch.object(gzip, 'compress', side_effect=AssertionError('compressed at request time')):
            status, headers, body = self.request('offline', **opts)
            self.assertEqual(status, 200)
            self.assertEqual(headers['Vary'], 'Accept-Encoding')
            self.assertEqual(headers['Content-Encoding'], 'gzip')
            self.assertEqual(int(headers['Content-Length']), len(body))
            self.assertEqual(gzip.decompress(body), raw)
            self.assertEqual(self.request('online', 'HEAD', **opts), (200, headers, b''))
            etag = headers['ETag']
            self.assertEqual(etag, f'"{hashlib.sha256(body).hexdigest()}"')
            code, meta, data = self.request('', HTTP_IF_NONE_MATCH=etag, **opts)
            self.assertEqual((code, data), (304, b''))
            for field in ('Content-Encoding', 'ETag', 'Vary', 'Content-Length'):
                self.assertEqual(meta[field], headers[field])
            code, plain, data = self.request('index.html', HTTP_IF_NONE_MATCH=etag)
            self.assertEqual((code, data), (200, raw))
            self.assertNotEqual(plain['ETag'], etag)
            self.assertEqual(plain['Vary'], 'Accept-Encoding')
            self.assertEqual(self.request('', HTTP_IF_NONE_MATCH=plain['ETag'], **opts)[0], 200)

        for value in ('', 'br', 'gzip;q=0', '*;q=0.7, gzip;Q=0.000', 'gzip;q=bad',
                      'gzip;q=0.2,identity;q=0.8'):
            self.assertEqual(self.request('', HTTP_ACCEPT_ENCODING=value), (200, plain, raw))
        for value in ('gzip', '*', 'br, *;q=0.4', 'gzip;q=1.000, *;q=0'):
            self.assertEqual(self.request('', HTTP_ACCEPT_ENCODING=value), (200, headers, body))
        self.assertEqual(self.request('', HTTP_ACCEPT_ENCODING='identity;q=0,gzip;q=0')[0], 406)
        code, meta, data = self.request('', HTTP_RANGE='bytes=50-99', **opts)
        self.assertEqual((code, data), (206, raw[50:100]))
        self.assertNotIn('Content-Encoding', meta)
        self.assertEqual(meta['ETag'], plain['ETag'])
        self.assertEqual(meta['Content-Range'], f'bytes 50-99/{len(raw)}')
        self.assertEqual(self.request('', HTTP_RANGE='bytes=50-99', HTTP_IF_RANGE=etag, **opts),
                         (200, plain, raw))

    def test_code_scope_savings_and_limits(self):
        raw = b'let x = 1234;\n' * 200
        supported = ['assets/boot.js', 'assets/map.mjs', 'assets/app.css', 'js/lib/a.wasm', 'sw.js']
        ignored = ['game-assets/app.js', 'Data/u.css', 'packs/other.html', 'assets/other.json']
        for name in supported + ignored:
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(raw)
        (self.root / 'assets/boot.js.gz').write_bytes(gzip.compress(raw, mtime=0))
        (self.root / 'small.js').write_bytes(b'a' * 1023)
        (self.root / 'noise.js').write_bytes(self.image)
        self.build()
        for name in supported + ignored + ['small.js', 'noise.js', 'assets/boot.js.gz']:
            status, headers, data = self.request(name, HTTP_ACCEPT_ENCODING='gzip')
            self.assertEqual(status, 200)
            if name in supported:
                self.assertEqual(headers['Content-Encoding'], 'gzip')
                self.assertEqual(gzip.decompress(data), raw)
            else:
                self.assertNotIn('Content-Encoding', headers)
                self.assertEqual(data, (self.root / name).read_bytes())
        for bound in ('MAX_CODE_FILE', 'MAX_CODE_INPUT', 'MAX_CODE_CACHE'):
            with patch.object(compact_http, bound, 1):
                self.assertFalse(compact_http.compressed_code(self.assets))
        with patch.object(compact_http, 'MAX_CODE_CACHE', len(gzip.compress(raw, compresslevel=6, mtime=0))):
            self.assertEqual(len(compact_http.compressed_code(self.assets)), 1)

    def test_ranges_use_logical_offsets_and_raw_gzip_bytes(self):
        self.build()
        for name in (self.model, self.model + '.gz', 'tile.tga', 'item.img', 'copy.glb'):
            raw = (self.root / name).read_bytes()
            for header, start, stop in (('0-127', 0, 128), ('481-', 481, len(raw)),
                                        ('-99', len(raw)-99, len(raw)), ('1023-999999', 1023, len(raw))):
                status, headers, body = self.request(name, HTTP_RANGE='bytes=' + header)
                self.assertEqual((status, body), (206, raw[start:stop]))
                self.assertEqual(headers['Content-Length'], str(stop-start))
                self.assertEqual(headers['Content-Range'], f'bytes {start}-{stop-1}/{len(raw)}')
            self.assertEqual(self.request(name, HTTP_RANGE='bytes=10-12', HTTP_IF_RANGE='"old"')[2], raw)
            self.assertEqual(self.request(name, HTTP_RANGE='bytes=1-2,4-7')[0], 200)
            for header in ('bytes=9-0', 'bytes=-0', 'bytes=999999-'):
                self.assertEqual(self.request(name, HTTP_RANGE=header)[0], 416)
        self.assertEqual(self.request('empty.txt', HTTP_RANGE='bytes=0-')[0], 416)

    def test_only_declared_urls_and_entry_routes_are_served(self):
        self.build()
        for route in ('', 'offline', 'online'):
            self.assertEqual(self.request(route)[2], (self.root / 'index.html').read_bytes())
        for missing in ('../index.html', compact.INDEX, 'files/index.html', 'game-assets', 'bad.glb', 'api'):
            self.assertEqual(self.request(missing)[0], 404)
        self.assertEqual(self.request(self.model, 'POST')[0], 405)

    def test_unsafe_paths_corrupt_bytes_and_partial_destinations(self):
        self.build()
        with self.assertRaises(FileExistsError):
            compact.pack(self.root, self.out)
        with self.assertRaises(ValueError):
            compact.unpack(self.out, self.out / 'other')
        stored = self.out / 'files' / (self.model + '.gz')
        data = stored.read_bytes()
        stored.write_bytes(data[:-1] + bytes([data[-1] ^ 1]))
        with self.assertRaises(ValueError):
            compact.unpack(self.out, self.full)
        self.assertFalse(self.full.exists())
        stored.unlink()
        stored.symlink_to(self.root / (self.model + '.gz'))
        with self.assertRaises(ValueError):
            compact.load(self.out)
        (self.root / 'link').symlink_to(self.root / 'data.obj')
        with self.assertRaises(ValueError):
            compact.pack(self.root, self.full)
        self.assertFalse(self.full.exists())

    def test_rejects_malformed_aliases_and_damaged_catalog(self):
        self.build()
        path = self.out / compact.INDEX
        original = gzip.decompress(path.read_bytes())
        for case in ('cycle', 'sha', 'offset', 'size', 'escape', 'duplicate', 'invalid_op', 'extra'):
            doc = json.loads(original)
            image = next(row for row in doc[2] if row[0] == 'item.img')
            if case == 'cycle':
                image[3][0][2] = 'item.img'
            elif case == 'sha':
                image[2] = '0' * 64
            elif case == 'offset':
                image[3][0][3] += 1
            elif case == 'size':
                image[1] = True
            elif case == 'escape':
                image[0] = '../outside.img'
            elif case == 'duplicate':
                doc[2].append(image)
            elif case == 'invalid_op':
                image[4] = 7
            else:
                doc[2].pop(0)
            path.write_bytes(gzip.compress(json.dumps(doc).encode()))
            with self.subTest(case=case), self.assertRaises(ValueError):
                compact.unpack(self.out, self.full)
            self.assertFalse(self.full.exists())
        with patch.object(compact, 'MAX_INDEX', 100), self.assertRaises(ValueError):
            compact.load(self.out)

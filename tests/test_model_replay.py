"""End-to-end replay of S6 model aliases, using synthetic assets only."""
import gzip
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zlib

import compact
import compact_http
import model_replay as replay
import models
import regions
import release
from tests.test_model_codec import model
from tests.test_models import glb, noise


class ModelReplayTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.dist = self.root / 'public'
        self.out = self.root / 'compact'
        self.cache = self.dist / 'munew-models'
        self.built = self.root / 'built'

    def add(self, name, data):
        file = self.dist / 'game-assets' / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(data)
        file.with_suffix('.glb.gz').write_bytes(gzip.compress(data, mtime=12))

    def example(self):
        self.add('Item/Shop/a.glb', model(1, texture=True, predictions=True))
        self.add('Item/Event/a.glb', model(2, texture=True, positions=True))
        common = [noise(5), noise(6)[:-200]]
        self.add('Effect/Fire/a.glb', glb(noise(0), buffers=[*common, noise(7)[:2048]]))
        self.add('Effect/Fire/b.glb', glb(noise(0), label='b', buffers=[*reversed(common), noise(8)[:2048]]))
        self.add('Logo/a.glb', glb(noise(0), noise(1), label='logo'))
        models.pack_models(self.root, scene=False, core=True)

    def test_replay_reuses_intact_source_and_masks_without_mutating_it(self):
        raw = glb(noise(6))
        name = 'game-assets/Monster/body.glb'

        def payload(slots):
            return replay._payload('glb', [], [[name, len(raw), slots]], lambda *_: raw)

        self.assertIs(payload([]), raw)
        masked = payload([[32, 120], [210, 23]])
        self.assertEqual(masked, raw[:32] + bytes(120) + raw[152:210] + bytes(23) + raw[233:])
        self.assertNotEqual(masked, raw)

    def test_verified_shared_bodies_serve_identical_get_head_etag_and_ranges(self):
        self.example()
        original = release.inventory(self.dist)
        compact.pack(self.dist, self.out, model_replay=True)
        version, _, rows = json.loads(gzip.decompress((self.out / compact.INDEX).read_bytes()))
        self.assertEqual(version, compact.REPLAY_FORMAT)
        virtual = [r for r in rows if len(r) == 5 and r[4] == release.REPLAY]
        self.assertCountEqual([r[3][2] for r in virtual], ['tables', 'pred', 'bundle', 'glb'])
        _, assets = compact.load(self.out)
        app = compact_http.application(assets)
        # No recompression or reads of an on-disk .bin during a player request.
        with patch.object(replay, 'rebuild', side_effect=AssertionError('late compression')):
            for name, size, sha, _, _ in virtual:
                self.assertFalse((self.out / 'files' / name).exists())
                raw = (self.dist / name).read_bytes()
                for method, extra, status, body in [
                    ('GET', {}, 200, raw), ('HEAD', {}, 200, b''),
                    ('GET', {'HTTP_RANGE': 'bytes=1-17'}, 206, raw[1:18]),
                    ('GET', {'HTTP_RANGE': 'bytes=-13'}, 206, raw[-13:]),
                    ('GET', {'HTTP_IF_NONE_MATCH': f'"{sha}"'}, 304, b''),
                ]:
                    env = dict(REQUEST_METHOD=method, PATH_INFO='/' + name, **extra)
                    meta = []
                    response = app(env, lambda code, h: meta.extend((int(code[:3]), dict(h))))
                    self.assertEqual((meta[0], b''.join(response)), (status, body))
                    self.assertEqual(meta[1]['ETag'], f'"{sha}"')
                    self.assertEqual(int(meta[1]['Content-Length']), len(body) if status == 206 else size)
                    self.assertNotIn('Content-Encoding', meta[1])
        compact.unpack(self.out, self.built)
        self.assertEqual(release.inventory(self.built), original)

    def test_cache_budget_and_disabled_mode_leave_physical_bodies(self):
        self.example()
        compact.pack(self.dist, self.root / 'plain')
        with patch.object(compact, 'MAX_REPLAY_CACHE', 0):
            compact.pack(self.dist, self.out, model_replay=True)
        self.assertEqual(release.inventory(self.out), release.inventory(self.root / 'plain'))
        one = max(f.stat().st_size for f in self.cache.glob('*.bin'))
        with patch.object(compact, 'MAX_REPLAY_CACHE', one):
            compact.pack(self.dist, self.root / 'partial', model_replay=True)
            assets = compact.load(self.root / 'partial')[1]
            used = sum(a.size for a in assets.values() if a.memory is not None)
            self.assertTrue(0 < used <= one)
        with patch.object(compact, 'MAX_REPLAY_CACHE', used - 1), self.assertRaises(ValueError):
            compact.load(self.root / 'partial')

    def test_reject_corrupt_or_incompatible_reconstruction_before_serving(self):
        self.example()
        compact.pack(self.dist, self.out, model_replay=True)
        index = self.out / compact.INDEX
        original = gzip.decompress(index.read_bytes())
        for case in ('format', 'order', 'memory', 'size', 'layout', 'inline', 'encoding'):
            doc = json.loads(original)
            rows = doc[2]
            item = next(r for r in rows if len(r) == 5 and r[4] == release.REPLAY and r[3][2] == 'bundle')
            spec = item[3]
            if case == 'format':
                doc[0] = compact.ATLAS_FORMAT
            elif case == 'order':
                rows.remove(item)
                rows.insert(0, item)
            elif case == 'memory':
                spec[0] = True
            elif case == 'size':
                spec[-1][0][1] = 2**40
            elif case == 'layout':
                spec[3] = [{}]
            elif case == 'inline':
                next(s for s in spec[4][0][2] if len(s) == 3)[2] = -1
            else:
                spec[1] ^= 1
            index.write_bytes(gzip.compress(json.dumps(doc).encode()))
            with self.subTest(case=case), self.assertRaises(ValueError):
                compact.unpack(self.out, self.built)
            self.assertFalse(self.built.exists())

    def test_stale_catalog_and_other_deflate_stream_keep_real_bytes(self):
        self.example()
        for file in self.cache.glob('*.json'):
            file.write_text('{"gzip":"stale","size":12}')
        compact.pack(self.dist, self.out, model_replay=True)
        self.assertEqual(len(list((self.out / 'files/munew-models').glob('*.bin'))), 4)
        self.example()
        path = self.cache / 'Logo.json'
        entries = replay.catalog(path.read_bytes())
        key = entries['a.glb'][1]
        source = self.cache / (key + '.bin')
        packed = gzip.compress(gzip.decompress(source.read_bytes()), compresslevel=1, mtime=15)
        digest = hashlib.sha256(packed).hexdigest()[:32]
        entries['a.glb'][1] = digest
        path.write_text(json.dumps(entries))
        source.unlink()
        (self.cache / (digest + '.bin')).write_bytes(packed)
        compact.pack(self.dist, self.built, model_replay=True)
        self.assertEqual((self.built / 'files/munew-models' / (digest + '.bin')).read_bytes(), packed)

    def test_gzip_settings_and_exact_layout_bounds(self):
        raw = noise(1)
        for level in (5, 8):
            c = zlib.compressobj(9, zlib.DEFLATED, 31, memLevel=level)
            packed = c.compress(raw) + c.flush()
            self.assertEqual(replay._gzip(raw, level, packed[9]), packed)
        key = 'munew-models/' + '0'*32 + '.bin'
        def unexpected(*_):
            self.fail('unexpected read')
        for memory, os_byte in ((8, 256), (9, 3), (True, 0)):
            with self.assertRaises(ValueError):
                replay.rebuild(key, 700, '0'*64,
                               [memory, os_byte, 'glb', [], [['game-assets/Item/a.glb', 1500, []]]], unexpected)
        for name, size, slots in (('game-assets/Item/../a.glb', 128, []),
                                  ('game-assets/Item/a.glb', replay.MAX_BODY + 1, []),
                                  ('game-assets/Item/a.glb', 128, [[0, 1]] * 65)):
            with self.assertRaises(ValueError):
                replay.rebuild(key, 700, '0'*64, [8, 3, 'glb', [], [[name, size, slots]]], unexpected)

    def test_regions_never_require_a_model_outside_their_own_package(self):
        self.example()
        self.add('Object1/tree.glb', model(3))
        self.add('Object2/tree.glb', model(3))
        models.pack_models(self.root, core=True)
        regions.pack(self.dist, self.out, model_replay=True, split_shared=True)
        regions.unpack(self.out, self.built, core_only=True)
        self.assertFalse((self.built / 'game-assets/Object1').exists())
        self.assertTrue((self.built / 'game-assets/Item/Shop/a.glb').exists())
        regions.unpack(self.out, self.root / 'all')
        self.assertEqual(release.inventory(self.dist), release.inventory(self.root / 'all'))

"""Exact GLB image references in full, incremental and regional archives."""
from io import BytesIO
import gzip
import json
from pathlib import Path
import random
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import release
import models
from tests.test_models import glb


class ImageArchiveTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.dist = self.root / 'client'
        self.dist.mkdir()
        self.package, self.out = self.root / 'client.mu', self.root / 'out'
        self.image = random.Random(103).randbytes(45001)
        self.a = self.dist / 'a.glb'
        self.b = self.dist / 'b.glb'
        self.a.write_bytes(glb(b'first', self.image))
        self.b.write_bytes(glb(self.image, b'middle', self.image, label='other'))
        (self.dist / 'cache.img').write_bytes(self.image)

    def inspect(self):
        with zipfile.ZipFile(self.package) as z:
            return json.loads(z.read('index.json')), z.read('data')

    def roundtrip(self, base=None):
        before = release.inventory(self.dist)
        release.pack(self.dist, self.package, base)
        release.unpack(self.package, self.out, base)
        self.assertEqual(release.inventory(self.out), before)
        self.assertEqual(release.inventory(self.dist), before)
        return self.inspect()

    def test_stream_slices_and_verify_omitted_source_bytes(self):
        files, _ = release.inventory(self.dist)
        rows = list(release.recipes(self.dist, files))
        self.assertTrue(release.share_model_ranges(self.dist, rows))
        row = next(row for row in rows if row[0] == self.b.name)
        start = row[3][0][0]
        with self.b.open('r+b') as src:
            src.seek(start)
            src.write(bytes([self.image[0] ^ 1]))
        with patch.object(Path, 'read_bytes', side_effect=AssertionError('buffered whole GLB')), \
                self.assertRaisesRegex(ValueError, 'Source changed'):
            release.write_row(self.dist, row, BytesIO())

    def test_reuses_identical_image_bytes_at_several_offsets(self):
        manifest, data = self.roundtrip()
        self.assertEqual(manifest[0], release.RANGE_FORMAT)
        self.assertEqual(data.count(self.image), 1)
        self.assertEqual(len(manifest[-1][1][3]), 2)
        self.assertLess(self.package.stat().st_size, len(self.image) + 2048)

    def test_non_image_views_can_share_local_bytes_without_adding_network_requests(self):
        # The two buffers contain the same non-image view in different containers.
        view = self.image[:1024]
        for model in (self.a, self.b):
            raw = glb(view, label=model.name).replace(b'"images"', b'"unused"')
            self.assertEqual(models.images(raw), [])
            model.write_bytes(raw)
        manifest, payload = self.roundtrip()
        self.assertEqual(manifest[0], release.RANGE_FORMAT)
        self.assertEqual(payload.count(view), 2)  # one model and the distinct .img

    def test_image_can_come_from_exact_gzip_and_cross_a_changed_delta(self):
        base = self.root / 'base'
        base.mkdir()
        (base / 'other').write_bytes(b'unchanged')
        (self.dist / 'other').write_bytes(b'unchanged')
        body = gzip.compress(self.a.read_bytes(), compresslevel=3, mtime=103)
        (self.dist / 'a.glb.gz').write_bytes(body)
        manifest, data = self.roundtrip(base)
        self.assertEqual(manifest[0], release.RANGE_DELTA)
        self.assertTrue(data.startswith(body))
        self.assertNotIn(self.image, data[len(body):])
        self.assertEqual((self.out / 'a.glb.gz').read_bytes(), body)

    def test_invalid_container_and_distinct_textures_keep_regular_payload(self):
        self.a.write_bytes(self.a.read_bytes()[:-1])
        self.b.write_bytes(glb(self.image + b'different'))
        manifest, _ = self.roundtrip()
        self.assertEqual(manifest[0], release.FORMAT)

    def test_no_unverified_offsets_or_partial_output(self):
        release.pack(self.dist, self.package)
        manifest, data = self.inspect()
        original = json.dumps(manifest)
        for problem in ('overlap', 'missing', 'start', 'end', 'source', 'self', 'bool',
                        'size', 'data', 'legacy', 'too-many'):
            with self.subTest(problem=problem):
                m = json.loads(original)
                spans = m[-1][1][3]
                if problem == 'overlap':
                    spans[1][0] = spans[0][0]
                elif problem == 'missing':
                    spans.clear()
                elif problem == 'start':
                    spans[0][3] = -1
                elif problem == 'end':
                    spans[0][3] = self.a.stat().st_size
                elif problem == 'source':
                    spans[0][2] = '../a.glb'
                elif problem == 'self':
                    spans[0][2] = 'b.glb'
                elif problem == 'bool':
                    spans[0][0] = True
                elif problem == 'size':
                    spans[0][1] = 0
                elif problem == 'legacy':
                    m[0] = release.FORMAT
                elif problem == 'too-many':
                    spans.extend([spans[0]] * 64)
                with zipfile.ZipFile(self.package, 'w') as z:
                    z.writestr('index.json', json.dumps(m))
                    z.writestr('data', data[:-1] if problem == 'data' else data)
                with self.assertRaises(ValueError):
                    release.unpack(self.package, self.out)
                self.assertFalse(self.out.exists())

    def test_model_edited_between_planning_and_packing(self):
        original = release.share_model_ranges

        def edit(root, rows):
            changed = original(root, rows)
            self.b.write_bytes(b'edited')
            return changed
        with patch.object(release, 'share_model_ranges', side_effect=edit):
            with self.assertRaisesRegex(ValueError, 'Source changed'):
                release.pack(self.dist, self.package)
        self.assertFalse(self.package.exists())

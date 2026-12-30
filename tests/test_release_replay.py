"""Optional regeneration of model bodies in full and incremental releases."""
import gzip
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import release
from tests.test_model_codec import build


class ReplayArchiveTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.dist = self.root / 'public'
        self.archive = self.root / 'build.mu'
        self.out = self.root / 'out'

    def inspect(self):
        with zipfile.ZipFile(self.archive) as z:
            return json.loads(z.read('index.json')), z.read('data')

    def test_replay_of_gzip_backed_models_and_image_slices(self):
        build(self.root)
        for glb in self.dist.rglob('*.glb'):
            glb.with_suffix('.glb.gz').write_bytes(gzip.compress(glb.read_bytes(), mtime=7))
        original = release.inventory(self.dist)
        plain = self.root / 'plain.mu'
        release.pack(self.dist, plain)
        release.pack(self.dist, self.archive, model_replay=True)
        doc, data = self.inspect()
        self.assertEqual(doc[0], release.REPLAY_FORMAT)
        ops = [row[4] for row in doc[-1] if len(row) == 5]
        self.assertEqual(ops.count(release.REPLAY), 4)
        self.assertIn(-1, ops)
        self.assertIn(release.SLICES, ops)
        for body in self.dist.rglob('*.bin'):
            self.assertNotIn(body.read_bytes(), data)
        self.assertLess(self.archive.stat().st_size, plain.stat().st_size * 0.90)
        release.unpack(self.archive, self.out)
        self.assertEqual(release.inventory(self.out), original)
        self.assertEqual(release.inventory(self.dist), original)

    def test_delta_reuses_unchanged_base_glbs(self):
        build(self.root)
        base = self.root / 'old'
        shutil.copytree(self.dist / 'game-assets', base / 'game-assets')
        original = release.inventory(base)
        release.pack(self.dist, self.archive, base, model_replay=True)
        doc, data = self.inspect()
        self.assertEqual(doc[0], release.REPLAY_DELTA)
        self.assertFalse(any(row[0].endswith('.glb') for row in doc[-1]))
        self.assertEqual(sum(len(row) == 5 and row[4] == release.REPLAY for row in doc[-1]), 4)
        self.assertFalse(any(p.read_bytes() in data for p in self.dist.rglob('*.bin')))
        image, = (row for row in doc[-1] if row[0].endswith('.img'))
        self.assertEqual(image[4], release.SLICES)
        self.assertTrue((base / image[3][0][2]).is_file())
        self.assertNotIn((self.dist / image[0]).read_bytes(), data)
        release.unpack(self.archive, self.out, base)
        self.assertEqual(release.inventory(self.out), release.inventory(self.dist))
        self.assertEqual(release.inventory(base), original)

    def test_delta_with_no_new_images_skips_glb_scan(self):
        build(self.root)
        base = self.root / 'old'
        shutil.copytree(self.dist, base)
        (self.dist / 'extra.txt').write_text('additional asset')
        with patch.object(release, 'model_views', side_effect=AssertionError('unneeded GLB scan')):
            release.pack(self.dist, self.archive, base, model_replay=True)
        self.assertEqual(self.inspect()[0][0], release.DELTA)

    def test_old_release_uses_no_replay_dependency(self):
        self.dist.mkdir()
        (self.dist / 'example.bin').write_bytes(b'not a model')
        release.pack(self.dist, self.archive, model_replay=True)
        self.assertEqual(self.inspect()[0][0], release.FORMAT)
        with patch.object(release, 'replay_api', side_effect=AssertionError('unneeded dependency')):
            release.unpack(self.archive, self.out)
            release.pack(self.dist, self.root / 'ordinary.mu')

    def test_corruption_unsupported_version_and_forward_reference_leave_no_output(self):
        build(self.root)
        release.pack(self.dist, self.archive, model_replay=True)
        original, payload = self.inspect()
        for case in ('legacy', 'wrong_hash', 'forward', 'invalid_spec', 'float_op'):
            with self.subTest(case=case):
                doc = json.loads(json.dumps(original))
                rows = doc[-1]
                row = next(r for r in rows if len(r) == 5 and r[4] == release.REPLAY)
                if case == 'legacy':
                    doc[0] = release.RANGE_FORMAT
                elif case == 'wrong_hash':
                    row[2] = '0' * 64
                elif case == 'forward':
                    rows.remove(row)
                    rows.insert(0, row)
                elif case == 'invalid_spec':
                    row[3] = []
                else:
                    row[4] = float(release.REPLAY)
                with zipfile.ZipFile(self.archive, 'w') as z:
                    z.writestr('index.json', json.dumps(doc))
                    z.writestr('data', payload)
                with self.assertRaises(ValueError):
                    release.unpack(self.archive, self.out)
                self.assertFalse(self.out.exists())

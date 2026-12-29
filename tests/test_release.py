"""Exercise compact distribution and recovery with synthetic files."""
import gzip
import hashlib
import json
from pathlib import Path
import random
import tempfile
import unittest
import zipfile
from unittest.mock import patch

import release


def snapshot(folder):
    return {p.relative_to(folder): p.read_bytes() if p.is_file() else None for p in folder.rglob('*')}


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.dist = self.root / 'dist'
        self.dist.mkdir()
        self.archive = self.root / 'client.mu'
        self.out = self.root / 'new'

    def test_roundtrip_preserves_sidecars_wrappers_and_aliases(self):
        data = self.dist / 'game-assets' / 'World1'
        data.mkdir(parents=True)
        (self.dist / 'empty').mkdir()
        (self.dist / 'index.html').write_text('client')
        (self.dist / 'assets-index.json').write_bytes(b'{}')
        (self.dist / '空 文件').write_bytes(b'')
        image = random.Random(13).randbytes(60000)
        for suffix, ext, offset in [('OZT', 'tga', 4), ('OZJ', 'jpg', 24)]:
            pixels = image + suffix.encode()
            raw = bytes(offset) + pixels
            (data / f'Tile.{suffix}').write_bytes(raw)
            (data / f'Tile.{suffix}.gz').write_bytes(gzip.compress(raw, compresslevel=3, mtime=5))
            (data / f'Tile.{ext}').write_bytes(pixels)
            (data / f'Alias.{ext}').write_bytes(pixels)
        (data / 'Other.jpeg').write_bytes(b'custom')
        source = snapshot(self.dist)
        release.pack(self.dist, self.archive)
        with zipfile.ZipFile(self.archive) as archive:
            _, _, rows = json.loads(archive.read('index.json'))
            self.assertEqual(sorted(row[4] for row in rows if len(row) == 5), [-1, -1, 0, 0, 4, 24])
        self.assertLess(self.archive.stat().st_size, len(image) * 3)
        release.unpack(self.archive, self.out)
        self.assertEqual(snapshot(self.out), source)
        self.assertEqual(snapshot(self.dist), source)
        (self.out / 'game-assets/World1/Tile.jpg').write_bytes(b'edit')
        self.assertEqual((self.out / 'game-assets/World1/Alias.jpg').read_bytes(), image + b'OZJ')

    def test_stale_truncated_invalid_and_missing_sidecars(self):
        for i, value in enumerate([gzip.compress(b'abc'), gzip.compress(b'abcd')[:-3], b'broken',
                                   gzip.compress(b'x' * 50000)]):
            name = self.dist / f'item{i}.glb'
            name.write_bytes(f'xyz{i}'.encode())
            name.with_suffix('.glb.gz').write_bytes(value)
        (self.dist / 'no.gz').write_bytes(gzip.compress(b'orphan'))
        (self.dist / 'other.glb').write_bytes(b'no sidecar')
        release.pack(self.dist, self.archive)
        release.unpack(self.archive, self.out)
        self.assertEqual(snapshot(self.out), snapshot(self.dist))

    def test_existing_output_and_links_are_rejected(self):
        with self.assertRaises(ValueError):
            release.pack(self.dist, self.dist / 'bad.zip')
        (self.dist / 'link').symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(ValueError):
            release.pack(self.dist, self.archive)
        self.assertFalse(self.archive.exists())
        (self.dist / 'link').unlink()
        release.pack(self.dist, self.archive)
        saved = self.archive.read_bytes()
        with self.assertRaises(FileExistsError):
            release.pack(self.dist, self.archive)
        self.assertEqual(saved, self.archive.read_bytes())
        link = self.root / 'alias'
        link.symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(ValueError):
            release.unpack(self.archive, link / 'other')
        self.assertFalse((self.root / 'other').exists())
        self.out.mkdir()
        (self.out / 'marker').write_bytes(b'keep')
        with self.assertRaises(FileExistsError):
            release.unpack(self.archive, self.out)
        self.assertEqual((self.out / 'marker').read_bytes(), b'keep')

    def test_malformed_records_leave_no_output(self):
        digest = hashlib.sha256(b'x').hexdigest()
        good = ['x', 1, digest]
        for row in [['../outside', 1, digest], ['sub/../../outside', 1, digest],
                    ['C:/outside', 1, digest], ['/outside', 1, digest],
                    ['..\\outside', 1, digest], ['bad', 1, 'wrong'],
                    ['bad', release.MAX_TREE + 1, digest], good,
                    ['bad', 1, digest, '../outside', 0], ['bad', 1, digest, 'missing', 0],
                    ['bad', 1, digest, 'x', 9]]:
            with self.subTest(row=row):
                with zipfile.ZipFile(self.archive, 'w') as bundle:
                    bundle.writestr('index.json', json.dumps([release.FORMAT, [], [good, row]]))
                    bundle.writestr('data', b'xx')
                with self.assertRaises((ValueError, OSError)):
                    release.unpack(self.archive, self.out)
                self.assertFalse(self.out.exists())
                self.assertFalse((self.root / 'outside').exists())

    def test_pack_write_failure_cleans_up(self):
        (self.dist / 'asset').write_bytes(b'keep')
        with patch.object(zipfile.ZipFile, 'writestr', side_effect=OSError('out of space')):
            with self.assertRaises(OSError):
                release.pack(self.dist, self.archive)
        self.assertFalse(self.archive.exists())
        self.assertEqual((self.dist / 'asset').read_bytes(), b'keep')

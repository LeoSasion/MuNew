"""Exercise compact distribution and recovery with synthetic files."""
import base64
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

    def test_inventory_validates_each_component_once_including_empty_folders(self):
        parent = self.dist / 'game-assets' / '世界 1'
        (parent / 'empty').mkdir(parents=True)
        (parent / 'one').write_bytes(b'1')
        (parent / 'two').write_bytes(b'2')
        with patch.object(release, 'safe', wraps=release.safe) as validate:
            files, dirs = release.inventory(self.dist)
        self.assertEqual(dirs, ['game-assets', 'game-assets/世界 1', 'game-assets/世界 1/empty'])
        self.assertEqual(list(files), ['game-assets/世界 1/one', 'game-assets/世界 1/two'])
        self.assertEqual([call.args[0] for call in validate.call_args_list],
                         ['game-assets', '世界 1', 'empty', 'one', 'two'])
        # A reserved Windows name must be rejected even on a POSIX builder.
        with patch.object(Path, 'iterdir', return_value=[self.dist / 'AUX.txt']):
            with self.assertRaisesRegex(ValueError, 'Unsafe path'):
                release.inventory(self.dist)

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

    def test_unmatched_image_sizes_do_not_read_wrappers_twice(self):
        (self.dist / 'Tile.OZJ').write_bytes(bytes(24) + b'one')
        (self.dist / 'Input.OZT').write_bytes(bytes(4) + b'two')
        image = self.dist / 'Alias.tga'
        image.write_bytes(b'different length')
        files, _ = release.inventory(self.dist)
        with patch.object(Path, 'open', side_effect=AssertionError('unexpected second read')):
            self.assertTrue(all(len(row) == 3 for row in release.recipes(self.dist, files)))
        image.write_bytes(b'two')
        files, _ = release.inventory(self.dist)
        row, = (row for row in release.recipes(self.dist, files) if row[0] == image.name)
        self.assertEqual(row[3:], ['Input.OZT', 4])

    def test_selection_checks_implicit_parent_and_every_leaf(self):
        bad = self.dist / 'folder'
        bad.symlink_to(self.root, target_is_directory=True)
        for name in ('folder/sub/x', 'folder'):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, 'symbolic'):
                release.pack(self.dist, self.archive, selection=({name: (0, '')}, []))
        bad.unlink()
        bad.mkdir()
        (bad / 'a').write_bytes(b'ok')
        (bad / 'b').symlink_to(bad / 'a')
        files = {'folder/a': (2, hashlib.sha256(b'ok').hexdigest()), 'folder/b': (0, '')}
        with self.assertRaisesRegex(ValueError, 'symbolic'):
            release.pack(self.dist, self.archive, selection=(files, ['folder']))
        self.assertFalse(self.archive.exists())

    def test_single_block_index_preserves_first_owner_and_skips_empty_files(self):
        chunk = bytes(release.BLOCK)
        for name, data in [('a', chunk), ('b', chunk), ('c', b''), ('d', chunk + b'd')]:
            (self.dist / name).write_bytes(data)
        blocks = {}
        files, _ = release.inventory(self.dist, blocks)
        self.assertEqual(blocks, {files['a'][1]: (self.dist / 'a', 0, release.BLOCK),
                                  hashlib.sha256(b'd').hexdigest(): (self.dist / 'd', release.BLOCK, 1)})

    def test_catalog_caps_encoded_and_inflated_bytes(self):
        path = self.dist / 'Object1.json'
        raw = json.dumps({'glb': 'X' * 200}).encode()
        encoded = base64.b64encode(gzip.compress(raw)).decode()
        path.write_bytes(raw)
        self.assertEqual(release.read_catalog(path, len(raw)), json.loads(raw))
        with self.assertRaises(ValueError):
            release.read_catalog(path, len(raw) - 1)
        for size in (len(raw) - 1, len(raw) + 1, float(len(raw)), -1):
            path.write_text(json.dumps({'size': size, 'gzip': encoded}))
            with self.subTest(size=size), self.assertRaises(ValueError):
                release.read_catalog(path, len(raw) + 1)
        path.write_text(json.dumps({'size': len(raw), 'gzip': encoded}))
        self.assertEqual(release.read_catalog(path, len(raw)), json.loads(raw))

    def test_pack_write_failure_cleans_up(self):
        (self.dist / 'asset').write_bytes(b'keep')
        with patch.object(zipfile.ZipFile, 'writestr', side_effect=OSError('out of space')):
            with self.assertRaises(OSError):
                release.pack(self.dist, self.archive)
        self.assertFalse(self.archive.exists())
        self.assertEqual((self.dist / 'asset').read_bytes(), b'keep')


class DeltaTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.base, self.dist = self.root / 'old', self.root / 'dist'
        self.base.mkdir()
        self.dist.mkdir()
        self.out = self.root / 'result'
        self.delta = self.root / 'delta.mu'
        self.data = random.Random(101).randbytes(8 * release.BLOCK + 17)
        (self.base / 'tile').write_bytes(self.data)
        (self.base / 'same').write_bytes(b'keep')
        (self.dist / 'same').write_bytes(b'keep')
        (self.dist / 'tile').write_bytes(self.data[:7] + b'edit' + self.data[11:])

    def roundtrip(self):
        original = snapshot(self.base)
        release.pack(self.dist, self.delta, self.base)
        release.unpack(self.delta, self.out, self.base)
        self.assertEqual(snapshot(self.dist), snapshot(self.out))
        self.assertEqual(snapshot(self.base), original)
        with zipfile.ZipFile(self.delta) as bundle:
            return json.loads(bundle.read('index.json')), bundle.read('data')

    def test_reuse_base_reader_across_blocks_and_literal_gaps(self):
        body = bytearray(self.data)
        body[2 * release.BLOCK] ^= 1
        body[6 * release.BLOCK] ^= 1
        (self.dist / 'tile').write_bytes(body)
        release.pack(self.dist, self.delta, self.base)
        handles = []
        original = Path.open

        def watch(path, *args, **kwargs):
            handle = original(path, *args, **kwargs)
            if path == self.base / 'tile':
                handles.append(handle)
            return handle

        with patch.object(Path, 'open', watch):
            release.unpack(self.delta, self.out, self.base)
        self.assertEqual(len(handles), 2)  # One inventory and one reconstruction.
        self.assertTrue(all(handle.closed for handle in handles))
        self.assertEqual((self.out / 'tile').read_bytes(), body)

    def test_sparse_change_transmits_one_block_and_no_unchanged_rows(self):
        manifest, payload = self.roundtrip()
        self.assertEqual(manifest[0], release.DELTA)
        self.assertEqual(len(manifest[-1]), 1)
        self.assertEqual(manifest[-1][0][0], 'tile')
        self.assertEqual(payload, (self.dist / 'tile').read_bytes()[:release.BLOCK])
        self.assertLess(self.delta.stat().st_size, release.BLOCK + 2048)
        (self.out / 'same').write_bytes(b'new')
        self.assertEqual((self.base / 'same').read_bytes(), b'keep')

    def test_moves_deletions_empty_paths_file_directory_swap_and_reordered_blocks(self):
        (self.base / 'deleted').write_bytes(b'delete')
        (self.base / 'empty').mkdir()
        (self.dist / 'empty').write_bytes(b'')
        (self.dist / 'tile').unlink()
        (self.dist / 'tile' / 'folder').mkdir(parents=True)
        b = release.BLOCK
        (self.dist / 'tile' / '文件').write_bytes(self.data[b:3*b] + self.data[:b])
        (self.dist / 'moved').write_bytes(self.data)
        _, payload = self.roundtrip()
        self.assertEqual(payload, b'')

    def test_changed_gzip_pair_and_alias_still_share_a_single_payload(self):
        raw = random.Random(21).randbytes(1234)
        for folder, contents in [(self.base, b'old'), (self.dist, raw)]:
            (folder / 'a').write_bytes(contents)
            (folder / 'a.gz').write_bytes(gzip.compress(contents, mtime=0))
            (folder / 'b').write_bytes(contents)
        (self.dist / 'tile').write_bytes(self.data)
        _, payload = self.roundtrip()
        self.assertEqual(payload, (self.dist / 'a.gz').read_bytes())

    def test_identical_tree_has_no_data(self):
        (self.dist / 'tile').write_bytes(self.data)
        manifest, payload = self.roundtrip()
        self.assertEqual(manifest[-4:], [[], [], [], []])
        self.assertFalse(payload)

    def test_wrong_base_missing_base_and_existing_output(self):
        release.pack(self.dist, self.delta, self.base)
        with self.assertRaises(ValueError):
            release.unpack(self.delta, self.out)
        with self.assertRaises(ValueError):
            release.unpack(self.delta, self.out, self.dist)
        with self.assertRaises(ValueError):
            release.unpack(self.delta, self.base / 'new', self.base)
        self.assertFalse(self.out.exists())
        self.out.mkdir()
        with self.assertRaises(FileExistsError):
            release.unpack(self.delta, self.out, self.base)
        self.assertTrue(self.out.exists())

    def test_rejects_redirected_base_and_output_inside_inputs(self):
        with self.assertRaises(ValueError):
            release.pack(self.dist, self.base / 'patch.mu', self.base)
        with self.assertRaises(ValueError):
            release.pack(self.dist, self.dist / 'patch.mu', self.base)
        (self.base / 'link').symlink_to(self.dist, target_is_directory=True)
        with self.assertRaises(ValueError):
            release.pack(self.dist, self.delta, self.base)
        self.assertFalse(self.delta.exists())

    def test_tampered_index_bad_references_and_broken_data_roll_back(self):
        release.pack(self.dist, self.delta, self.base)
        before = snapshot(self.base)
        with zipfile.ZipFile(self.delta) as bundle:
            saved, body = bundle.read('index.json'), bundle.read('data')
        for mode in ['result', 'block', 'count', 'size', 'file', 'dir', 'duplicate', 'data', 'extra']:
            with self.subTest(mode=mode):
                manifest = json.loads(saved)
                row = manifest[-1][0]
                data = body
                if mode == 'result':
                    manifest[2] = None
                elif mode == 'block':
                    row[3][1] = '../fake'
                elif mode == 'count':
                    row[3].pop()
                elif mode == 'size':
                    row[3][1] = row[3][-1]
                elif mode == 'file':
                    row[0] = '../escape'
                elif mode == 'dir':
                    manifest[4].append('../escape')
                elif mode == 'duplicate':
                    manifest[-1].append(row)
                elif mode == 'data':
                    data = body[:-1]
                else:
                    data += b'!'
                with zipfile.ZipFile(self.delta, 'w') as bundle:
                    bundle.writestr('index.json', json.dumps(manifest))
                    bundle.writestr('data', data)
                with self.assertRaises(ValueError):
                    release.unpack(self.delta, self.out, self.base)
                self.assertFalse(self.out.exists())
                self.assertFalse((self.root / 'escape').exists())
                self.assertEqual(snapshot(self.base), before)

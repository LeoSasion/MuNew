"""Verify the optional model cache with synthetic GLBs only."""
import gzip
import json
from pathlib import Path
import random
import struct
import tempfile
import unittest
from unittest.mock import patch

import models
import prepare


def glb(*images, label='test'):
    data = bytearray(b'PROP')
    views = []
    for image in images:
        views.append({'buffer': 0, 'byteOffset': len(data), 'byteLength': len(image)})
        data += image
        data += b'\0' * (-len(data) % 4)
    doc = {'asset': {'version': '2.0', 'generator': label},
           'buffers': [{'byteLength': len(data)}], 'bufferViews': views,
           'images': [{'bufferView': i, 'mimeType': 'image/webp'} for i in range(len(views))]}
    header = json.dumps(doc).encode()
    header += b' ' * (-len(header) % 4)
    return (struct.pack('<4sIII4s', b'glTF', 2, 28 + len(header) + len(data), len(header), b'JSON')
            + header + struct.pack('<I4s', len(data), b'BIN\0') + data)


def noise(seed):
    rng = random.Random(seed)
    return bytes(rng.randrange(256) for _ in range(8123))


class ModelTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.client = Path(temp.name)
        (self.client / '.git').mkdir()
        self.dest = self.client / 'public/munew-models'
        self.first = self.client / 'public/game-assets/Object1/tree.glb'
        self.second = self.client / 'public/game-assets/Object2/rock.glb'
        for n, path in enumerate((self.first, self.second)):
            path.parent.mkdir(parents=True)
            path.write_bytes(glb(noise(0), noise(1+n), noise(3), label=str(n)))

    def entry(self, path):
        index = self.dest / (path.parent.name + '.json')
        return json.loads(index.read_text()).get(path.name)

    def test_shared_across_maps_round_trip(self):
        models.pack_models(self.client)
        self.assertEqual(len(list(self.dest.glob('*.img'))), 2)
        before = 0
        for path in (self.first, self.second):
            sha, name, size, regions = self.entry(path)
            restored = bytearray(gzip.decompress((self.dest / (name + '.bin')).read_bytes()))
            self.assertEqual(len(restored), size)
            for offset, length, key in regions:
                image = (self.dest / (key + '.img')).read_bytes()
                self.assertEqual(len(image), length)
                restored[offset:offset+length] = image
            self.assertEqual(models.digest(restored), sha)
            self.assertEqual(restored, path.read_bytes())
            before += len(gzip.compress(restored, compresslevel=9))
        self.assertLess(sum(p.stat().st_size for p in self.dest.iterdir()), before)

    def test_filters_bad_chunks_and_small_images(self):
        raw = self.first.read_bytes()
        for bad in [raw[:19], raw[:-1], raw.replace(b'glTF', b'XXXX'),
                    raw.replace(b'BIN\0', b'FAKE'), raw.replace(b'"bufferView": 0', b'"bufferView": 9'),
                    raw.replace(b'"byteLength": 8123', b'"byteLength": 9999'), glb(b'tiny')]:
            self.assertEqual(models.images(bad), [])

    def test_no_gain_after_other_models_decline(self):
        self.first.write_bytes(glb(bytes(81920), noise(99)))
        self.second.write_bytes(glb(bytes(81920)))
        third = self.first.with_name('other.glb')
        third.write_bytes(glb(noise(99)))
        models.pack_models(self.client)
        self.assertFalse(list(self.dest.glob('*.img')))
        self.assertIsNone(self.entry(third))

    def test_repair_and_retire_only_verified_chunks(self):
        models.pack_models(self.client)
        images = list(self.dest.glob('*.img'))
        original = images[0].read_bytes()
        images[0].write_bytes(b'broken')
        models.pack_models(self.client)
        self.assertEqual(images[0].read_bytes(), original)
        images[0].write_bytes(b'local')
        self.second.unlink()
        models.pack_models(self.client)
        self.assertIsNone(self.entry(self.first))
        self.assertIsNone(self.entry(self.second))
        self.assertEqual(images[0].read_bytes(), b'local')
        self.assertFalse(images[1].exists())

    def test_no_redirected_cache(self):
        self.dest.symlink_to(self.client)
        with self.assertRaises(ValueError):
            models.pack_models(self.client)

    def test_install_only_builds_when_selected_and_preserves_selection(self):
        state = self.client / '.git/state'
        with patch.multiple(prepare, WORK=self.client, STATE=state), patch.object(prepare, 'git', return_value=''), \
                patch.object(prepare, 'pack_models') as build:
            prepare.install({}, {}, True)
            build.assert_not_called()
            prepare.install({}, {}, True, shared_models=True)
            build.assert_called_once_with(self.client)
            prepare.install({}, json.loads(state.read_text()), True)
            self.assertEqual(build.call_count, 2)

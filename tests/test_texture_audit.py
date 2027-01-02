"""Read-only GLB footprint and duplicate accounting, with synthetic images."""
import hashlib
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from art import encode_png
from tests.test_asset_refs import binary
from tests.test_models import glb
import texture_audit as audit


class Footprints(unittest.TestCase):
    def test_one_pixel_block_rounding_and_nonsquare_mips(self):
        self.assertEqual(audit.footprint(1, 1),
                         dict(rgba8Base=4, block4x4Base=16, rgba8MipChain=4, block4x4MipChain=16))
        # Levels: 9x5, 4x2, 2x1, 1x1. Each tail still occupies one block.
        self.assertEqual(audit.footprint(9, 5),
                         dict(rgba8Base=180, block4x4Base=96, rgba8MipChain=224, block4x4MipChain=144))
        self.assertEqual(audit.footprint(1, 16)['rgba8MipChain'], 4 * 31)
        with self.assertRaises(ValueError):
            audit.footprint(0, 4)

    def test_no_implicit_pillow_dependency_on_other_tools(self):
        with patch.object(audit, 'Image', None), self.assertRaisesRegex(ValueError, 'Pillow'):
            audit.audit('.')


@unittest.skipUnless(audit.Image, 'Requires Pillow')
class Audit(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.one = self.root / 'first.glb'
        self.second = self.root / 'nested/second.GLB'
        self.second.parent.mkdir()
        self.png = encode_png(4, 4, 6, (b'\x00' + b'\xff' * 16) * 4)

    def test_distinct_per_image_model_and_scene_without_writes(self):
        second_image = encode_png(4, 4, 6, bytes(17 * 4))
        self.one.write_bytes(glb(self.png, self.png, second_image))
        self.second.write_bytes(glb(self.png))
        before = {f: (f.read_bytes(), f.stat().st_mtime_ns) for f in (self.one, self.second)}
        result = audit.audit(self.root, top=1)
        self.assertEqual(result['models'], 2)
        self.assertEqual(result['formats'], {'PNG': 4})
        self.assertEqual(result['duplicates'], 2)
        self.assertEqual(result['sharedImages'], 1)
        self.assertEqual(result['mostSharedBytes'][0]['models'], ['first.glb', 'nested/second.GLB'])
        self.assertEqual(result['mostSharedBytes'][0]['duplicateMipBytes'], 84)
        self.assertEqual(len(result['largestModels']), 1)
        self.assertEqual(result['largestModels'][0]['model'], 'first.glb')
        for key, n in [('perImage', 4), ('distinctPerModel', 3), ('distinctOverall', 2)]:
            self.assertEqual(result[key]['rgba8Base'], n * 64)
            self.assertEqual(result[key]['rgba8MipChain'], n * 84)
            self.assertEqual(result[key]['block4x4MipChain'], n * 48)
            self.assertEqual(result[key]['encoded'], len(second_image) + (n - 1) * len(self.png))
        self.assertEqual(before, {f: (f.read_bytes(), f.stat().st_mtime_ns) for f in before})

    def test_repeated_slots_count_separately_but_read_and_probe_each_view_once(self):
        data = glb(self.png, self.png, b'bad', b'bad').replace(b'"bufferView": 1', b'"bufferView": 0')
        self.one.write_bytes(data)
        self.second.write_bytes(data)
        with patch.object(audit.Image, 'open', wraps=audit.Image.open) as opened, \
                patch.object(hashlib, 'sha256', wraps=hashlib.sha256) as hashed:
            result = audit.audit(self.root)
        self.assertEqual(hashed.call_count, 6)
        self.assertEqual(opened.call_count, 2)
        self.assertEqual(result['perImage']['images'], 4)
        self.assertEqual(result['distinctPerModel']['images'], 2)
        self.assertEqual(result['distinctOverall']['images'], 1)
        self.assertEqual(result['skipped'], {'unsupportedOrInvalidImage': 4})

    def test_rejected_or_external_images_are_reported(self):
        self.one.write_bytes(glb(b'unrecognized', self.png))
        self.second.write_bytes(binary({'images': [
            {'uri': 'https://example.org/secret.png'}, {'uri': 'data:image/png;base64,aA=='},
            {'bufferView': 0}], 'bufferViews': [{'buffer': 1}]}))
        result = audit.audit(self.root, top=0)
        self.assertEqual(result['skipped'], dict(unsupportedOrInvalidImage=1, externalURI=1,
                                                 dataURI=1, nonEmbeddedBuffer=1))
        self.assertEqual(result['largestModels'], [])
        self.assertEqual(result['perImage']['images'], 1)

    def test_reject_invalid_inputs_symlinks_and_truncated_images(self):
        with self.assertRaisesRegex(ValueError, 'No GLBs'):
            audit.audit(self.root)
        self.one.symlink_to(self.second)
        with self.assertRaisesRegex(ValueError, 'symlink'):
            audit.audit(self.root)
        self.one.unlink()
        for bad in [glb(self.png)[:-1], glb(self.png).replace(b'"byteOffset": 4', b'"byteOffset": 9'),
                    binary({'images': [{'bufferView': -1}]})]:
            self.one.write_bytes(bad)
            with self.assertRaisesRegex(ValueError, 'first.glb'):
                audit.audit(self.root)

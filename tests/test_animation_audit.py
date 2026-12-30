"""Read-only audit of animation tables, including bit-exact recovery."""
import gzip
from pathlib import Path
import random
import struct
from tempfile import TemporaryDirectory
import unittest

import animation_audit as audit
import model_codec as codec
from tests.test_model_codec import model
from tests.test_models import glb, noise


class AnimationAudit(unittest.TestCase):
    def test_opaque_components_and_plane_order(self):
        for width in (12, 16):
            rows = struct.pack('<6I', 0, 0x80000000, 0x7fc01234, 0xffffffff, 0x7f800000, 0xdeadbeef) * 4
            for mode in (1, 2):
                encoded = audit.predict(rows, width, mode)
                self.assertEqual(audit.predict(encoded, width, mode, True), rows)
            self.assertEqual(audit.unplane(codec.planes(rows, width), width, 1), rows)
            self.assertEqual(audit.unplane(codec.word_planes(rows, width), width, 4), rows)
            self.assertEqual(audit.unplane(rows, width, width), rows)

    def test_trial_preserves_dictionary_geometry_and_literal_sections(self):
        # Synthetic smooth keys force the candidate path even if the stock
        # game gains too little to justify changing its browser decoder.
        rng = random.Random(731)
        head = codec.compact([[[32, 90, 45, 1, 24], [12, 2001, 2000, 4], [16, 2000, 0, 16]], [], []])
        model_header = struct.pack('<I', len(head)) + head
        mesh = rng.randbytes(90 + 45 * 32 + 45 + (24 - 45) * 12)
        ids = bytes(4002)
        def keys(width):
            return b''.join(struct.pack('<I', i * 1031 + j * 95) for i in range(2000) for j in range(width//4))
        data = model_header + mesh + ids + codec.word_planes(keys(12), 12) + keys(16) + b'literal'
        baseline = gzip.compress(data, compresslevel=9, mtime=0)
        better = audit.trial(baseline, {12, 16})
        self.assertLess(len(better), len(baseline))
        raw = gzip.decompress(better)
        self.assertEqual(audit.transform(raw[1:], {12, 16}, raw[0])[1], data)

    def test_sampling_and_image_deduplication_without_writes(self):
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            for i in range(4):
                (folder / f'Monster{i}.glb').write_bytes(glb(noise(1), label='x' * (4 * i)))
            (folder / 'effect.glb').write_bytes(b'ignored')
            (folder / 'Monster7.glb').write_bytes(model(5, predictions=True))
            paths = audit.sample(folder, 0)
            self.assertEqual(len(paths), 5)
            self.assertEqual(audit.sample(folder, 2), [paths[1], paths[3]])
            before = {p: p.read_bytes() for p in folder.iterdir()}
            result = audit.audit(paths)
            self.assertEqual(result['imageBytes'], len(noise(1)))
            self.assertGreaterEqual(result['tested'], 1)
            self.assertGreaterEqual(result['savedBytes'], 0)
            self.assertEqual(before, {p: p.read_bytes() for p in folder.iterdir()})
            with self.assertRaises(ValueError):
                audit.sample(folder, 10)
            (folder / 'Monster42.glb').symlink_to(paths[0])
            with self.assertRaises(ValueError):
                audit.sample(folder, 0)

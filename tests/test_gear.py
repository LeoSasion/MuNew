import gzip
import json
from pathlib import Path
import random
import struct
from tempfile import TemporaryDirectory
import unittest

import gear


def model(slot, texture, overlap=False):
    rows = random.Random(slot).randbytes(320) * 20
    blob = rows + b'gap!' + texture + b'end!'
    doc = {'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': len(rows), 'byteStride': 32},
                           {'buffer': 0, 'byteOffset': len(rows) + (-4 if overlap else 4),
                            'byteLength': len(texture)}],
           'images': [{'bufferView': 1}], 'name': slot}
    header = json.dumps(doc).encode()
    header += b' ' * (-len(header) % 4)
    return (struct.pack('<4sIII4s', b'glTF', 2, 28 + len(header) + len(blob), len(header), b'JSON') +
            header + struct.pack('<I4s', len(blob), b'BIN\0') + blob)


class GearTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / '.git').mkdir()
        self.player = self.root / 'public/game-assets/Player'
        self.player.mkdir(parents=True)
        self.cache = self.root / 'public/munew-gear'
        self.texture = random.Random(1).randbytes(16384)
        for slot in gear.SLOTS:
            (self.player / (slot + 'Class01.glb')).write_bytes(model(slot, self.texture))

    def test_unchanged_rows_only_try_literal_and_split_header_once(self):
        pieces = [(0, 0, b'x' * 40), (1, 32, self.texture)]
        original = {'a': (40 + len(self.texture), 'hash', pieces)}
        for relative in (False, True):
            self.assertEqual(len(list(gear.candidates(original, relative))), 1)

    def test_view_gaps_preserved_and_bad_inputs_skipped(self):
        raw = model('Armor', self.texture)
        self.assertEqual(b''.join(p[2] for p in gear.sections(raw)), raw)
        for bad in (raw[:-1], model('Armor', self.texture, True), raw[:10], b'nope' + raw[4:]):
            self.assertIsNone(gear.sections(bad))

    def test_exact_index_width_and_incompressible_rows(self):
        for count, width in ((256, 1), (257, 2)):
            data = random.Random(count).randbytes(count * 24)
            self.assertEqual(gear.vertices(data, 24), (len(data), data))
            spec, packed = gear.vertices(data * 2, 24)
            self.assertEqual(spec, [len(data) * 2, 24, count])
            self.assertEqual(len(packed), count * width * 2 + len(data))
            self.assertEqual(int.from_bytes(packed[(count-1)*width:count*width], 'little'), count - 1)

    def test_relative_distances_and_byte_ranges(self):
        for count, stride in ((255, 24), (256, 32), (257, 36)):
            rows = random.Random(count).randbytes(count * stride)
            spec, packed = gear.vertices(rows * 2, stride, relative=True)
            self.assertEqual(spec, [len(rows) * 2, stride, count, 1])
            # The second pass reaches all the way back to row zero.
            distances = [0] * count + list(range(count, 0, -1))
            expected = bytes(d & 255 for d in distances)
            if count > 255:
                expected += bytes(d >> 8 for d in distances)
            for a, b in ((0, 12), (12, 16), (16, 23), (23, stride)):
                expected += b''.join(rows[i+a:i+b] for i in range(0, len(rows), stride))
            self.assertEqual(packed, expected)

    def test_rig_fragments_reused_without_reserializing_json(self):
        rig = b'"skins":[{"skeleton":1,"joints":[1, 2]}],'
        originals = {}
        for i, slot in enumerate(gear.SLOTS):
            header = (bytes([i]) * 20 + b'{"nodes":[{"name":"bone_0_root"}],' + rig +
                      b'"animations":[{"name":"' + slot.encode() + b'"}]}  ')
            originals[slot] = len(header), gear.digest(header), [(0, 0, header)]
        (archive, _), = gear.candidates(originals, relative=True)
        data = gzip.decompress(archive)
        self.assertEqual(data.count(rig), 1)
        start = 4 + gear.LENGTH.unpack_from(data)[0]
        layout, files = json.loads(data[4:start])
        blocks = []
        for length in layout:
            blocks.append(data[start:start+length])
            start += length
        for name, (_, _, ids) in files.items():
            restored = b''.join(blocks[index] for index in ids)
            self.assertEqual(restored, originals[name][2][0][2])

    def test_dedup_and_repeat_build(self):
        original = {p: p.read_bytes() for p in self.player.iterdir()}
        gear.pack_gear(self.root)
        entry = json.loads((self.cache / 'Class.json').read_text())['01']
        key, size, packed, costs = entry
        path = self.cache / (key + '.bin')
        self.assertLess(packed, sum(costs))
        self.assertEqual(path.stat().st_size, packed)
        raw = gzip.decompress(path.read_bytes())
        self.assertEqual(len(raw), size)
        self.assertEqual(raw.count(self.texture), 1)
        mtime = path.stat().st_mtime_ns
        gear.pack_gear(self.root)
        self.assertEqual(mtime, path.stat().st_mtime_ns)
        self.assertEqual(original, {p: p.read_bytes() for p in self.player.iterdir()})

    def test_stale_set_removal_is_scoped_to_generated_bytes(self):
        gear.pack_gear(self.root)
        path, = self.cache.glob('*.bin')
        other = self.cache / ('a' * 32 + '.bin')
        other.write_bytes(b'local')
        (self.player / 'BootClass01.glb').write_bytes(b'broken')
        gear.pack_gear(self.root)
        self.assertFalse(path.exists())
        self.assertEqual(other.read_bytes(), b'local')
        self.assertEqual((self.cache / 'Class.json').read_text(), '{}')

    def test_rejects_redirected_private_index_before_publishing(self):
        target = self.root / 'mine'
        target.write_bytes(b'{}')
        (self.root / '.git/munew-gear.json').symlink_to(target)
        with self.assertRaisesRegex(ValueError, 'symlink'):
            gear.pack_gear(self.root)
        self.assertFalse(self.cache.exists())
        self.assertEqual(target.read_bytes(), b'{}')

    def test_no_redirected_output(self):
        self.cache.symlink_to(self.player, target_is_directory=True)
        with self.assertRaises(ValueError):
            gear.pack_gear(self.root)
        self.assertEqual(len(list(self.player.iterdir())), 5)

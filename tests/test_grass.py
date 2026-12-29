"""Synthetic OZT cards for the row reduction and fallback contract."""
import base64
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

from grass import grass_ramp


def card(rows, depth=4, top=True):
    header = bytearray(22)
    header[4] = header[6] = 2
    struct.pack_into('<HHBB', header, 16, len(rows[0]), len(rows), 8 * depth, 32 if top else 0)
    return bytes(header) + b'id' + b''.join(
        bytes((b, g, r, a)[:depth]) for row in (rows if top else reversed(rows))
        for r, g, b, a in row)


class GrassTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.first = self.root / 'TileGrass01.OZT'
        self.third = self.root / 'TileGrass03.OZT'

    def test_missing_vs_transparent(self):
        self.assertEqual(grass_ramp(self.root), '')
        self.third.write_bytes(card([[(200, 100, 50, 7)]]))
        self.assertEqual(base64.b64decode(grass_ramp(self.root)), (bytes(11) + b'\xff') * 64)

    def test_orientation_weighted_mean_and_slot_order(self):
        gap = [(7, 6, 5, 7)] * 2
        tip = [(10, 22, 40, 8), (50, 55, 60, 8)]
        root = [(40, 20, 50, 200), (70, 80, 20, 100)]
        self.third.write_bytes(card([[(1, 2, 3, 0)]], depth=3))
        for top in (True, False):
            self.first.write_bytes(card([gap, tip, root, gap], top=top))
            tail = bytes(4) + bytes([1, 2, 3, 255])
            expected = ((bytes([50, 40, 40, 255]) + tail) * 32 +
                        (bytes([30, 38, 50, 255]) + tail) * 32)
            self.assertEqual(base64.b64decode(grass_ramp(self.root)), expected)

    def test_invalid_or_unreadable_card_keeps_original_loader(self):
        valid = card([[(1, 2, 3, 255)]])
        self.first.write_bytes(valid)
        for invalid in (b'', valid[:-1], valid[:6] + b'\x03' + valid[7:]):
            self.third.write_bytes(invalid)
            self.assertIsNone(grass_ramp(self.root))
        with patch.object(Path, 'read_bytes', side_effect=PermissionError):
            self.assertIsNone(grass_ramp(self.root))

    def test_symlinks_are_not_followed(self):
        self.first.write_bytes(card([[(10, 20, 30, 255)]]))
        self.third.symlink_to(self.first)
        self.assertIsNone(grass_ramp(self.root))
        self.third.unlink()
        self.third.symlink_to(self.root, target_is_directory=True)
        self.assertIsNone(grass_ramp(self.third))

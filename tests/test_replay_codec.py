"""Rebuild selected model layouts from originals without running encoder trials."""
import gzip
import json
import struct
import unittest
from unittest.mock import patch

import model_codec as codec
import models
from tests.test_model_codec import model


def encode(raw):
    packed, _, flag = codec.encode(raw, codec.inspect(raw), predictive=True)
    body = gzip.decompress(packed)
    size, = struct.unpack_from('<I', body)
    layouts = json.loads(body[4:4+size])[0]
    return body, layouts, flag == 'pred'


class ReplayTests(unittest.TestCase):
    def test_byte_identical_with_and_without_xyz_and_predictors(self):
        for xyz in (False, True):
            for pred in (False, True):
                with self.subTest(xyz=xyz, pred=pred):
                    raw = bytearray(model(0, texture=True, positions=xyz, predictions=pred))
                    start, size, _ = models.images(raw)[0]
                    raw[start:start+size] = bytes(size)
                    body, layouts, predictive = encode(raw)
                    self.assertEqual(predictive, pred)
                    self.assertEqual(any(len(layout) == 5 for layout in layouts), xyz)
                    before = bytes(raw)
                    with patch.object(codec, 'table', side_effect=AssertionError), \
                            patch.object(gzip, 'compress', side_effect=AssertionError):
                        restored = codec.replay(raw, layouts, predictive)
                    self.assertIsInstance(restored, bytes)
                    self.assertEqual(restored, body)
                    self.assertEqual(before, raw)

    def test_rejects_inconsistent_or_out_of_bounds_layouts(self):
        raw = model(0, positions=True)
        _, layouts, _ = encode(raw)
        width, count, unique, unit, points = layouts[0]
        self.assertEqual((width, unique, points), (32, 1020, 255))
        for row in (None, [], [width, count, unique], [width, count, unique, unit, points, 1],
                    [width, count, unique, True], [width, count, unique, 2],
                    [width, count, -1, 1], [width, count, 0, 1, 1],
                    [width, count, unique, unit, points+1], [width, count, unique, width, points],
                    [width, count, unique+1, 1], [width, count+1, unique, unit],
                    [width+1, count, unique, unit], [width, 10**80, 0, 1]):
            with self.subTest(row=row), self.assertRaises(ValueError):
                codec.replay(raw, [row, *layouts[1:]], False)
        for source, hints, pred in ((raw[:-1], layouts, False), (raw, layouts, 1), (None, layouts, False),
                                    (raw, layouts, True), (raw, layouts[1:], False), (raw, None, False)):
            with self.assertRaises(ValueError):
                codec.replay(source, hints, pred)

    def test_caps_and_binding_only_payload(self):
        raw = model(0, predictions=True)
        _, layouts, _ = encode(raw)
        for cap in ('MAX_MODEL', 'MAX_SPANS', 'MAX_HEADER', 'MAX_ROWS', 'MAX_BINDINGS'):
            with self.subTest(cap=cap), patch.object(codec, cap, 1), self.assertRaises(ValueError):
                codec.replay(raw, layouts, True)
        meta = codec.compact({'skins': [{'skeleton': 0, 'joints': [0, 1]}]})
        meta += b' ' * (-len(meta) % 4)
        raw = (struct.pack('<4sIII4s', b'glTF', 2, 28 + len(meta), len(meta), b'JSON')
               + meta + struct.pack('<I4s', 0, b'BIN\0'))
        body, layouts, pred = encode(raw)
        self.assertEqual(layouts, [])
        self.assertEqual(codec.replay(raw, layouts, pred), body)

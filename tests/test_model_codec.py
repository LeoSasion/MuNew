"""Synthetic GLBs shared with the client codec and download tests."""
import gzip
import json
import random
import struct
import unittest
from pathlib import Path

import model_codec as codec
import models


def model(seed, *, texture=False, spaced=False, overlap=False, sparse=False):
    rng = random.Random(seed)
    data = bytearray()
    views = []

    def add(block, **kwargs):
        views.append(dict(buffer=0, byteOffset=len(data), byteLength=len(block), **kwargs))
        data.extend(block)
        return len(views) - 1

    # Sets on either side of the one-byte distance limit. Include signed
    # zero and distinct NaN payloads to catch conversions via Python/JS floats.
    for count, width in [(255, 32), (256, 36)]:
        rows = [rng.randbytes(width) for _ in range(count)]
        rows[0] = struct.pack('<4I', 0, 0x80000000, 0x7fc00001, 0x7fc00002) + rows[0][16:]
        add(b''.join(rows + rows[:1] + rng.choices(rows, k=1500)), byteStride=width)
    if overlap:
        views[1]['byteOffset'] = 4
    times = add(struct.pack('<256f', *range(256)))
    keys = [rng.randbytes(16) for _ in range(20)]
    rot = add(b''.join(rng.choices(keys, k=256)))
    accessors = [
        dict(bufferView=times, count=256, componentType=5126, type='SCALAR'),
        dict(bufferView=rot, count=256, componentType=5126, type='VEC4'),
    ]
    if sparse:
        accessors[1]['sparse'] = {}
    channels = [dict(sampler=i, target=dict(node=i + 1, path='rotation')) for i in range(3)]
    clips = [dict(name=name, samplers=[dict(input=0, output=1)] * 3, channels=channels)
             for name in ('idle', 'run')]
    doc = dict(asset=dict(version='2.0'), bufferViews=views, accessors=accessors,
               skins=[dict(skeleton=1, joints=[1, 2, 3])], animations=clips)
    if texture:
        image = add(random.Random(88).randbytes(8192))
        doc['images'] = [dict(bufferView=image, mimeType='image/png')]
    doc['buffers'] = [dict(byteLength=len(data))]
    meta = json.dumps(doc).encode() if spaced else codec.compact(doc)
    meta += b' ' * (-len(meta) % 4)
    return (struct.pack('<4sIII4s', b'glTF', 2, 28 + len(meta) + len(data), len(meta), b'JSON')
            + meta + struct.pack('<I4s', len(data), b'BIN\0') + data)


def build(client):
    for seed, folder in enumerate(('Monster', 'NPC', 'Object1', 'Object2')):
        path = Path(client) / 'public/game-assets' / folder / 'sample.glb'
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(model(seed, texture=seed >= 2))
    models.pack_models(client)


class ModelCodecTests(unittest.TestCase):
    def test_groups_shared_tracks_bindings_and_both_index_widths(self):
        raw = model(0)
        spans = codec.inspect(raw)
        packed, size = codec.encode(raw, spans)
        self.assertEqual((packed, size), codec.encode(raw, spans))
        self.assertLess(len(packed), len(gzip.compress(raw, compresslevel=9)))
        src = gzip.decompress(packed)
        self.assertEqual(len(src), size)
        layouts, bindings, ranges = json.loads(src[4:4+struct.unpack_from('<I', src)[0]])
        self.assertEqual({w: u for w, _, u, _ in layouts if w >= 32}, {32: 255, 36: 256})
        self.assertEqual([n for w, n, _, _ in layouts if w == 16], [256])
        self.assertEqual(bindings, [[-1, 1, 3], [3, 5, 7]])
        self.assertEqual([i for _, _, i in ranges if i < 0], [-1, -2, -2])

    def test_keep_unrecognized_bytes_literal(self):
        raw = model(7, spaced=True, sparse=True, texture=True)
        spans = codec.inspect(raw)
        self.assertEqual([k for _, _, k in spans], [32, 36, 4])
        self.assertLessEqual(max(at+n for at, n, _ in spans), models.images(raw)[0][0])
        self.assertIsNone(codec.inspect(model(1, overlap=True)))
        self.assertIsNone(codec.inspect(raw[:-1]))
        invalid = raw.replace(b'"count": 256', b'"count": "a"')
        self.assertEqual([k for _, _, k in codec.inspect(invalid)], [32, 36])
        self.assertIsNone(codec.table(bytes(4 * (codec.MAX_ROWS + 1)), 4))

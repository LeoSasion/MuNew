"""Synthetic GLBs shared with the client codec and download tests."""
import gzip
import json
import random
import struct
import unittest
from pathlib import Path

import model_codec as codec
import models


def model(seed, *, texture=False, spaced=False, overlap=False, sparse=False, positions=False, predictions=False):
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
        if positions:
            # Keep distinct positions even when only the sign bit of a zero
            # or the payload of a NaN differs. Vary all non-position bytes.
            rows[1] = struct.pack('<3I', 0, 0, 0x7fc00001) + rows[1][12:]
            rows[2] = struct.pack('<3I', 0, 0x80000000, 0x7fc00002) + rows[2][12:]
            if width == 36:
                # Common high bytes favour splitting positions by byte.
                for i in range(3, count):
                    point = b''.join(rng.randbytes(2) + b'\x80\x3f' for _ in range(3))
                    rows[i] = point + rows[i][12:]
            repeats = rows[1:] + rows * 2
            rng.shuffle(repeats)
            rows += [r[:12] + rng.randbytes(width - 12) for r in [rows[0], *repeats]]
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
    if predictions:
        # A regular accessor run with backwards sampler
        # references exercises both positive and negative prediction steps.
        total = 384
        view = add(bytes(14 * total))
        offset = 0
        samplers = []
        for i in range(total):
            rotation = i % 2
            accessors.append(dict(name=f"anim_8_bone_{i//2}_{'R' if rotation else 'T'}",
                                  type='VEC4' if rotation else 'VEC3', componentType=5126,
                                  count=1, bufferView=view, byteOffset=offset))
            offset += 16 if rotation else 12
            samplers.append(dict(input=0, output=2+(i ^ 1), interpolation='LINEAR'))
        clips[0]['samplers'] = samplers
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
    def test_predicts_accessor_offsets_and_signed_sampler_steps(self):
        for positions in (False, True):
            raw = model(0, positions=positions, predictions=True)
            spans = codec.inspect(raw)
            old, _, xyz = codec.encode(raw, spans, versioned=True)
            self.assertEqual(xyz, positions)
            packed, size, flag = codec.encode(raw, spans, predictive=True)
            self.assertEqual(flag, 'pred')
            self.assertLessEqual(len(packed) * 100, len(old) * 99)
            data = gzip.decompress(packed)
            self.assertEqual(len(data), size)
            end = 4 + struct.unpack_from('<I', data)[0]
            layouts, signatures, _ = json.loads(data[4:end])
            self.assertEqual(any(len(t) == 5 for t in layouts), positions)
            accessors, = [s for s in signatures if s[0] == -2]
            samplers, = [s for s in signatures if s[0] == -3]
            self.assertEqual(accessors, [-2, 8, 4, 1, 0, *range(384)])
            self.assertEqual(samplers[:8], [-3, 0, 3, -1, 3, -1, 3, -1])

    def test_only_canonical_runs_are_predicted(self):
        raw = model(1, predictions=True, spaced=True)
        self.assertEqual(list(codec.prediction_ranges(raw)), [])
        spans = codec.inspect(raw)
        self.assertEqual(codec.encode(raw, spans, predictive=True),
                         codec.encode(raw, spans, versioned=True))
        raw = model(2, predictions=True)
        # Keep the same byte lengths. Split at an unexpected offset and
        # leave custom names, output widths and non-linear samplers literal.
        raw = raw.replace(b'"byteOffset":12}', b'"byteOffset":17}', 1)
        raw = raw.replace(b'anim_8_bone_2_T', b'anim_8_bone_2_X')
        raw = raw.replace(b'bone_2_R","type":"VEC4', b'bone_2_R","type":"VEC3')
        raw = raw.replace(b'"LINEAR"', b'"CUSTOM"', 1)
        runs = list(codec.prediction_ranges(raw))
        accessors = [s for _, _, s in runs if s[0] == -2]
        self.assertEqual([s[4:] for s in accessors[:3]], [(0, 0), (17, 1), (28, 2, 3)])
        self.assertEqual(accessors[3][4:6], (84, 6))
        for at, n, _ in runs:
            self.assertNotIn(b'CUSTOM', raw[at:at+n])

    def test_whole_stream_trials_preserve_exact_bytes_and_skip_marginal_savings(self):
        rng = random.Random(123)
        mixed = b''.join(bytes(rng.randrange(32) + k for _ in range(5000)) for k in range(0, 256, 32))
        for data in (b'abc', rng.randbytes(32768), mixed):
            standard = gzip.compress(data, compresslevel=9, mtime=0)
            chosen = codec.pack_stream(data)
            self.assertEqual(chosen, codec.pack_stream(data))
            self.assertEqual(gzip.decompress(chosen), data)
            if chosen != standard:
                self.assertGreaterEqual(len(standard) - len(chosen), max(128, (len(standard)+99)//100))

    def test_position_ids_reuse_only_identical_triples(self):
        raw = model(0, positions=True)
        spans = codec.inspect(raw)
        original, _ = codec.encode(raw, spans)
        packed, size, uses_positions = codec.encode(raw, spans, versioned=True)
        self.assertTrue(uses_positions)
        self.assertLessEqual(len(packed) * 100, len(original) * 99)
        src = gzip.decompress(packed)
        self.assertEqual(len(src), size)
        end = 4 + struct.unpack_from('<I', src)[0]
        layouts, _, _ = json.loads(src[4:end])
        found = []
        for layout in layouts:
            width, count, unique, unit = layout[:4]
            if unique:
                end += count * (1 if unique <= 255 else 2)
            if len(layout) == 4:
                end += width * (unique or count)
                continue
            n = layout[4]
            found.append((width, unique, n))
            self.assertIn(unit, (1, 4))
            self.assertEqual(src[end:end+n], bytes(n))
            # The first repeat is the oldest position. A distance of 256
            # puts a zero in the low plane and a one in the high plane.
            self.assertEqual(src[end+n], n & 255)
            if n > 255:
                self.assertEqual(src[end+unique+n], n >> 8)
            end += unique * (1 if n <= 255 else 2) + 12*n + (width-12)*unique
        self.assertEqual(found, [(32, 1020, 255), (36, 1024, 256)])

    def test_no_shared_positions_preserves_the_previous_gzip(self):
        raw = model(1)
        spans = codec.inspect(raw)
        self.assertEqual(codec.encode(raw, spans, versioned=True), (*codec.encode(raw, spans), False))

    def test_small_saving_relative_to_literal_data_keeps_old_body(self):
        raw = model(1, positions=True)
        spans = codec.inspect(raw)
        self.assertTrue(codec.encode(raw, spans, versioned=True)[2])
        # Simulate a large, incompressible texture outside the selected spans.
        raw += random.Random(201).randbytes(1024 * 1024)
        self.assertEqual(codec.encode(raw, spans, versioned=True), (*codec.encode(raw, spans), False))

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

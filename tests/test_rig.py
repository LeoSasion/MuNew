"""Exercise the v1 rig layout with synthetic 60 Hz clips only."""
import gzip
import hashlib
import json
import math
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

import rig


def fixture(actions=284, bones=50):
    nodes = [{"name": f"bone{i}"} for i in range(bones)]
    scene = dict(asset={"version": "2.0"}, nodes=nodes, scenes=[{"nodes": list(range(bones))}])
    channels = [{"sampler": 2*i+j, "target": {"node": i, "path": path}}
                for i in range(bones) for j, path in enumerate(("translation", "rotation"))]
    targets = [[node["name"], rotate] for node in nodes for rotate in (False, True)]
    data = bytearray()
    accessors, animations, clips = [], [], []

    def accessor(kind, count, block):
        accessors.append(dict(bufferView=0, byteOffset=len(data), count=count,
                              type=kind, componentType=5126))
        data.extend(block)
        return len(accessors) - 1

    for i in range(actions):
        n = 32 + i % 7
        name = f"action{i}"
        clips.append([name, len(data)//4, n, []])
        times = accessor("SCALAR", n, struct.pack(f"<{n}f", *(j/60 for j in range(n))))
        samplers = []
        for bone in range(bones):
            # Identical static translations recur across actions. Include
            # tracks that differ only by the sign of a zero component.
            position = struct.pack("<3f", bone, -0.0 if i % 2 else 0.0, 1.0)
            angles = ((0.0013 * i + 0.01 * bone) * (1 + 0.005 * j) for j in range(n))
            rotation = b"".join(struct.pack("<4f", 0.6 * math.sin(a), 0.8 * math.sin(a), 0, math.cos(a))
                                for a in angles)
            for kind, block in (("VEC3", position * n), ("VEC4", rotation)):
                clips[-1][3].append(len(data)//4)
                samplers.append(dict(input=times, output=accessor(kind, n, block)))
        animations.append(dict(name=name, channels=channels, samplers=samplers))

    gltf = dict(scene, accessors=accessors, animations=animations, buffers=[dict(byteLength=len(data))],
                bufferViews=[dict(buffer=0, byteLength=len(data))])
    meta = json.dumps(gltf, separators=(',', ':')).encode()
    meta += b' ' * (-len(meta) % 4)
    glb = (struct.pack('<4sIII4s', b'glTF', 2, 28 + len(meta) + len(data), len(meta), b'JSON')
           + meta + struct.pack('<I4s', len(data), b'BIN\0') + data)
    return glb, dict(scene=scene, targets=targets, clips=clips), bytes(data)


class RigTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.client = Path(temp.name)
        self.src = self.client / "public/game-assets/Player/player.glb"
        self.src.parent.mkdir(parents=True)
        self.dest = self.src.with_name("player-v1.rig")

    def test_all_tracks_bit_exact(self):
        glb, header, source = fixture()
        self.src.write_bytes(glb)
        with patch.object(rig, "PLAYER_SHA256", hashlib.sha256(glb).hexdigest()):
            rig.pack_rig(self.client)
        payload = self.dest.read_bytes()
        self.assertLess(len(payload), len(rig._encode(header, source)))
        raw = gzip.decompress(payload)
        size, = struct.unpack_from("<I", raw)
        self.assertEqual(size % 4, 0)
        actual = json.loads(raw[4:4+size])
        data = raw[4+size:]
        self.assertEqual(actual["size"], len(data))
        self.assertLess(len(data), len(source))
        self.assertEqual(actual["scene"], header["scene"])
        self.assertEqual(actual["targets"], header["targets"])
        self.assertEqual(len(actual["clips"]), 284)
        for expected, decoded in zip(header["clips"], actual["clips"]):
            name, t, n, offsets = decoded
            self.assertEqual((name, n, len(offsets)), (expected[0], expected[2], 100))
            self.assertEqual(data[4*t:4*(t+n)], source[4*expected[1]:4*(expected[1]+n)])
            for old, new, (_, rotate) in zip(expected[3], offsets, actual["targets"]):
                length = n * (16 if rotate else 12)
                self.assertEqual(data[4*new:4*new+length], source[4*old:4*old+length])

    def test_keep_original_when_compaction_costs_more(self):
        _, header, data = fixture(15, 2)
        with patch.object(rig, "_encode", side_effect=[b"old", b"larger"]) as encode:
            self.assertEqual(rig._pack(header, memoryview(data)), b"old")
            self.assertEqual(encode.call_count, 2)

    def test_no_duplicates_skip_second_compression(self):
        _, header, data = fixture(3, 2)
        with patch.object(rig, "_encode", wraps=rig._encode) as encode:
            rig._pack(header, memoryview(data))
            self.assertEqual(encode.call_count, 1)

    def test_unchanged_then_replaced_source(self):
        glb, _, _ = fixture(15, 2)
        self.src.write_bytes(glb)
        with patch.object(rig, "PLAYER_SHA256", hashlib.sha256(glb).hexdigest()):
            rig.pack_rig(self.client)
            stamp = self.dest.stat().st_mtime_ns
            rig.pack_rig(self.client)
            self.assertEqual(self.dest.stat().st_mtime_ns, stamp)
            self.src.write_bytes(b"other model")
            rig.pack_rig(self.client)
            self.assertFalse(self.dest.exists())

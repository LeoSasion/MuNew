"""Build a lossless, optional animation cache for the pinned mesh-free rig."""
import gzip
import hashlib
import json
import struct
from pathlib import Path

PLAYER_SHA256 = "34bf609f29b3587fb51140e83a5ed43bee3c9dfa2b3d7ad35d26a3be58c844a5"


def _encode(header, data):
    meta = json.dumps(dict(header, size=len(data)), separators=(',', ':')).encode()
    meta += b' ' * (-len(meta) % 4)
    return gzip.compress(struct.pack("<I", len(meta)) + meta + data, compresslevel=6, mtime=0)


def _pack(header, data):
    original = _encode(header, data)
    compact = bytearray()
    offsets = {}

    def share(start, count):
        # Offsets in the v1 header count floats. Compare raw bytes, preserving
        # even the sign of zero. Views into the GLB avoid copying track keys.
        track = data[4 * start:4 * (start + count)]
        offset = offsets.get(track)
        if offset is None:
            offset = offsets[track] = len(compact) // 4
            compact.extend(track)
        return offset

    # Keep nearby tracks from each clip together for gzip. A smaller float
    # buffer may still cost more on the wire if the new offsets compress poorly.
    widths = [4 if rotation else 3 for _, rotation in header["targets"]]
    clips = []
    for name, t, n, values in header["clips"]:
        time = share(t, n)
        tracks = [share(offset, n * width) for offset, width in zip(values, widths)]
        clips.append([name, time, n, tracks])
    if len(compact) >= len(data):
        return original
    candidate = _encode(dict(header, clips=clips), compact)
    return min(original, candidate, key=len)


def pack_rig(client):
    folder = Path(client) / "public/game-assets/Player"
    glb = folder / "player.glb"
    if not glb.is_file():
        return
    packed = folder / "player-v1.rig"
    raw = glb.read_bytes()
    # The fast path assumes 60 Hz linear channels with a shared time track per action.
    # Never make those assumptions about a replacement model.
    if hashlib.sha256(raw).hexdigest() != PLAYER_SHA256:
        if packed.is_file():
            packed.unlink()
        return
    end = 20 + struct.unpack_from("<I", raw, 12)[0]
    gltf = json.loads(raw[20:end])
    data = memoryview(raw)[end + 8:]
    nodes = gltf["nodes"]
    actions = gltf["animations"]
    channels = actions[0]["channels"]
    offsets = [a.get("byteOffset", 0) // 4 for a in gltf["accessors"]]
    clips = []
    for a in actions:
        sampler = a["samplers"]
        times = sampler[0]["input"]
        clips.append([a["name"], offsets[times], gltf["accessors"][times]["count"],
                      [offsets[sampler[c["sampler"]]["output"]] for c in channels]])
    header = dict(scene={k: gltf[k] for k in ("asset", "nodes", "scenes")},
                  targets=[[nodes[c["target"]["node"]]["name"], c["target"]["path"] == "rotation"]
                           for c in channels], clips=clips)
    payload = _pack(header, data)
    if not packed.exists() or packed.read_bytes() != payload:
        tmp = packed.with_suffix(".rig.tmp")
        tmp.write_bytes(payload)
        tmp.replace(packed)

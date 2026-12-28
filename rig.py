"""Build a lossless, optional animation cache for the pinned mesh-free rig."""
import gzip
import hashlib
import json
import struct
from pathlib import Path


def pack_rig(client):
    folder = Path(client) / "public/game-assets/Player"
    glb = folder / "player.glb"
    if not glb.is_file():
        return
    packed = folder / "player-v1.rig"
    raw = glb.read_bytes()
    # The fast path assumes 60 Hz linear channels with a shared time track per action.
    # Never make those assumptions about a replacement model.
    if hashlib.sha256(raw).hexdigest() != "34bf609f29b3587fb51140e83a5ed43bee3c9dfa2b3d7ad35d26a3be58c844a5":
        if packed.is_file():
            packed.unlink()
        return
    end = 20 + struct.unpack_from("<I", raw, 12)[0]
    gltf = json.loads(raw[20:end])
    data = raw[end + 8:]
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
                           for c in channels], clips=clips, size=len(data))
    meta = json.dumps(header, separators=(',', ':')).encode()
    meta += b' ' * (-len(meta) % 4)
    payload = gzip.compress(struct.pack("<I", len(meta)) + meta + data, compresslevel=6, mtime=0)
    if not packed.exists() or packed.read_bytes() != payload:
        tmp = packed.with_suffix(".rig.tmp")
        tmp.write_bytes(payload)
        tmp.replace(packed)

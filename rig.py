"""Build a lossless, optional animation cache for the pinned mesh-free rig."""
import gzip
import hashlib
import json
import struct
from pathlib import Path

from art import publish

PLAYER_SHA256 = "34bf609f29b3587fb51140e83a5ed43bee3c9dfa2b3d7ad35d26a3be58c844a5"


def _encode(header, data, level=6):
    meta = json.dumps(dict(header, size=len(data)), separators=(',', ':')).encode()
    meta += b' ' * (-len(meta) % 4)
    return gzip.compress(struct.pack("<I", len(meta)) + meta + data, compresslevel=level, mtime=0)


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


def _pack_frames(header, data):
    """Share frame-aligned prefixes and seams using ordinary v1 float offsets."""
    widths = [1] + [4 if rotation else 3 for _, rotation in header["targets"]]
    rows = []
    unique = {}
    for _, time, count, values in header["clips"]:
        row = []
        for width, pos in zip(widths, [time, *values]):
            key = width, bytes(data[4*pos:4*(pos + count*width)])
            row.append(unique.setdefault(key, key))
        rows.append(row)

    def order(key):
        width, track = key
        # Group similar starting poses inside gzip's history window. Sort
        # unsigned bits to leave signed zero and every floating payload intact.
        return width, struct.unpack_from(f"<{width}I", track), track

    bank = bytearray()
    offsets = {}
    previous = None
    # Descending order places a track before all of its shorter prefixes.
    for key in sorted(unique, key=order, reverse=True):
        width, track = key
        overlap = 0
        if previous and previous[0] == width:
            if previous[1].startswith(track):
                offsets[key] = offsets[previous]
                continue
            # Consecutive actions often return to a common pose. Reference
            # that exact tail again without removing any frame from playback.
            step = 4 * width
            overlap = min(len(track), len(bank) // step * step)
            while overlap and not bank.endswith(track[:overlap]):
                overlap -= step
        offsets[key] = (len(bank) - overlap) // 4
        bank.extend(track[overlap:])
        previous = key

    clips = [[name, offsets[row[0]], count, [offsets[k] for k in row[1:]]]
             for (name, _, count, _), row in zip(header["clips"], rows)]
    return _encode(dict(header, clips=clips), bank, level=9)


def _smallest(header, data):
    # A smaller bank can cost more once gzip has compressed the offset table.
    return min(_pack(header, data), _pack_frames(header, data), key=len)


def pack_rig(client, *, disabled=False):
    folder = Path(client) / "public/game-assets/Player"
    glb = folder / "player.glb"
    packed = folder / "player-v1.rig"
    if any(path.is_symlink() for path in (glb, packed, *folder.parents, folder)):
        raise ValueError("Refusing a redirected animation cache")
    raw = glb.read_bytes() if glb.is_file() and not disabled else b""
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
    payload = _smallest(header, data)
    publish(packed, payload)

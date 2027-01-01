"""Compare two isolated production builds made with identical Vite settings.

Use --dist with an app-only output (index.html + assets, without publicDir
or delivery sidecars). The client path is the prepared S6 client.
Generate the baseline JSON by redirecting stdout with no baseline argument.
"""
import argparse
import gzip
import hashlib
import json
from pathlib import Path

LIMIT = 4_000_000
MAP_LIMIT = 10_000_000


def measured_files(root, javascript=False):
    counts = dict(files=0, bytes=0)
    if javascript:
        counts.update(js=0, js_gzip9=0, non_js=0)
    digest = hashlib.sha256()
    for path in sorted(root.rglob("*")):
        if path.is_symlink():
            raise ValueError(f"Unexpected symlink in inputs: {path}")
        if not path.is_file():
            continue
        raw = path.read_bytes()
        if raw.startswith(b"version https://git-lfs.github.com/spec/v1"):
            raise ValueError(f"Missing LFS content: {path}")
        digest.update(path.relative_to(root).as_posix().encode("utf8") + b"\0")
        digest.update(hashlib.sha256(raw).digest())
        counts["files"] += 1
        counts["bytes"] += len(raw)
        if javascript:
            if path.suffix in {".js", ".mjs"}:
                counts["js"] += len(raw)
                counts["js_gzip9"] += len(gzip.compress(raw, compresslevel=9, mtime=0))
            else:
                counts["non_js"] += len(raw)
    if not counts["files"]:
        raise ValueError(f"No inputs in {root}")
    counts["tree_sha256"] = digest.hexdigest()
    return counts


def check(dist, client, baseline, limit=LIMIT):
    if {item.name for item in dist.iterdir()} != {"assets", "index.html"}:
        raise ValueError("Expected the application output without game assets or sidecars")
    build = measured_files(dist, True)
    static = {k: measured_files(client / k) for k in ("public", "Data", "Data-v097d")}
    result = dict(vite=build, static_inputs=static)
    if not baseline:
        return result, True
    previous = json.loads(baseline.read_text(encoding="utf8"))
    same = static == previous["static_inputs"]
    delta = {k: build[k] - previous["vite"][k] for k in ("bytes", "js", "js_gzip9", "non_js")}
    # Already shipped files. Also count an uncached client loading the whole
    # actor and both sets of optional material overrides, without any rebates.
    public = client / "public"
    npc = public / "game-assets" / "NPC"
    names = ("Female01", "FemaleHead02", "FemaleUpper02", "FemaleLower02", "FemaleBoots02")
    glb = sum((npc / (name + ".glb")).stat().st_size for name in names)
    optional = sum((public / "packs" / pack / "NPC" / name).stat().st_size
                   for pack in ("upscaled-512", "upscaled-1024")
                   for name in ("magic_shop01a.ozj.webp", "magic_shop02.ozt.webp"))
    cost = sum(max(0, delta[k]) for k in ("js", "non_js")) + glb + optional
    result.update(static_inputs_identical=same, delta=delta,
                  existing_lumen_glb=glb, existing_optional_maps=optional,
                  limit_bytes=limit, conservative_bytes=cost, headroom_bytes=limit - cost)
    # A change to any external asset invalidates the assumption of zero new
    # static content. Require a fresh review instead of counting it as free.
    return result, same and cost <= limit


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, required=True)
    parser.add_argument("--client", type=Path, default=Path("runtime/client"))
    parser.add_argument("baseline", nargs="?", type=Path)
    parser.add_argument("--scope", default="inn", choices=["inn", "map"],
                        help="Distribution budget in decimal MB (inn 4, entire Lorencia 10)")
    args = parser.parse_args()
    limit = MAP_LIMIT if args.scope == "map" else LIMIT
    data, valid = check(args.dist, args.client, args.baseline, limit)
    print(json.dumps(data, indent=2))
    if not valid:
        raise SystemExit(f"Static files changed or {args.scope} exceeds {limit:,} bytes")

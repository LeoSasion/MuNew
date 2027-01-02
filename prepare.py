"""Prepare a disposable upstream checkout with the MuNew source changes."""
import argparse
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
from tempfile import TemporaryDirectory

import asset_refs
import assets as guard
from gear import pack_gear
from grass import SUPPLEMENTS, bake_grass
from rig import pack_rig
from art import pack_art, publish
from models import pack_models
from terrain import pack_terrain

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "client"
WORK = ROOT / "runtime" / "client"
UPSTREAM = "https://github.com/Ignies/OpenMu-Client-Babylon.git"
REV = "41147b8171fae04825eb6ad59b0b6a973cf928f3"
STATE = WORK / ".git" / "munew.json"
PBR_MANIFEST = "Data/PBR/manifest.json"
DARK_SOUL = "src/common/munew-dark-soul"
DRAGON_FLAME = SOURCE / "dragon-flame"
DRAGON_MODELS = {f"public/game-assets/Player/{part}Male22.glb": f"mudragon22{part.lower()}v1"
                 for part in ("Helm", "Armor", "Glove", "Pant", "Boot")}
PATCH_GROUPS = ("startup", "common", "ecs", "terrain", "render", "ui", "online", "graphics", "lifetime")
BUILD_FILES = {"vite.config.ts", "public/sw.js", "tools/assetsIndex.ts", "package.json"}
REMOVED = ("characterLightSystem", "monsterGlowSystem", "monsterVisualSystem")


def git(*args, stdin=None):
    return subprocess.run(["git", "-C", str(WORK), *args], check=True,
                          text=True, input=stdin, stdout=subprocess.PIPE).stdout.strip()


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def patch_targets(patches):
    # Reject collisions before writing anything, including on Windows.
    seen = set()
    for line in git("apply", "--numstat", *patches).splitlines():
        name = line.split("\t")[2]
        if ((name not in BUILD_FILES and not name.startswith("src/")) or
                ".." in Path(name).parts or Path(name).as_posix() != name or
                "\\" in name or ":" in name or name.casefold() in seen):
            raise SystemExit(f"Unexpected or duplicate patch target {name}")
        seen.add(name.casefold())
        yield name


def overlay(directory):
    # Read the pinned blobs together, independent of local edits and the index.
    patches = [SOURCE / "patches" / f"{group}.diff" for group in PATCH_GROUPS]
    files = {name: directory / name for name in patch_targets(patches)}
    refs = "".join(f"{REV}:{name}\n" for name in files).encode()
    batch = BytesIO(subprocess.check_output(["git", "-C", WORK, "cat-file", "--batch"], input=refs))
    for name, target in files.items():
        header = batch.readline().split()
        if len(header) != 3 or header[1] != b"blob":
            raise SystemExit(f"Missing upstream file {name}")
        body = batch.read(int(header[2]))
        if batch.read(1) != b"\n":
            raise SystemExit(f"Incomplete upstream file {name}")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(body)
    # A parent Git checkout would otherwise filter paths by its own prefix.
    subprocess.run(["git", "-c", "core.autocrlf=false", "apply", "--no-index", *patches], cwd=directory, check=True,
                   env={**os.environ, "GIT_CEILING_DIRECTORIES": str(directory.parent.resolve())})
    files.update({p.relative_to(SOURCE).as_posix(): p for p in (SOURCE / "src").rglob("*.ts")})
    # Stage the isolated panel sources. Runtime preparation routes the data maps to PBR.
    maps = SOURCE / DARK_SOUL
    if not maps.is_symlink():
        files.update({p.relative_to(SOURCE).as_posix(): p for p in maps.glob("*.webp")
                      if not p.is_symlink() and p.is_file()})
    files["tools/trimDist.mjs"] = SOURCE / "tools/trimDist.mjs"
    files["tools/downloadCatalog.ts"] = SOURCE / "tools/downloadCatalog.ts"
    return files


def stage_dragon_flame(files, merged):
    """Stage the five self-contained S6 models and their authored maps as a unit."""
    for path, label in DRAGON_MODELS.items():
        model = guard.regular(DRAGON_FLAME / Path(path).name)
        with model.open("rb") as stream:
            doc, binary = asset_refs._document(stream, True)
        if not binary or any("uri" in item for k in ("images", "buffers") for item in doc.get(k, [])):
            raise ValueError(f"Expected an embedded Dragon Flame GLB in {model}")
        if not any(len(skin.get("joints", [])) == 52 for skin in doc.get("skins", [])):
            raise ValueError(f"Expected the S6 player skeleton in {model}")
        if not any(image.get("name") == "Player/" + label for image in doc.get("images", [])):
            raise ValueError(f"Missing Dragon Flame albedo {label} in {model}")
        files[path] = model
        emit = "mudragon22_black" if label in ("mudragon22glovev1", "mudragon22pantv1") else label + "_e"
        entry = {}
        for channel, name in (("normal", label + "_n"), ("metallicRoughness", label + "_mr35"), ("emissive", emit)):
            source = guard.regular(DRAGON_FLAME / (name + ".png"))
            if not source.is_file():
                raise ValueError(f"Missing Dragon Flame map {source}")
            entry[channel] = "munew-dragon-flame/" + source.name
            files["Data/PBR/" + entry[channel]] = source
        if label in merged and merged[label] != entry:
            raise SystemExit(f"Conflicting PBR key {label} in {WORK / PBR_MANIFEST}")
        merged[label] = entry


def stage_equipment_pbr(files, directory):
    """Merge isolated equipment keys into the live S6 manifest in one write."""
    source = guard.regular(SOURCE / DARK_SOUL / "manifest.json")
    entries = json.loads(source.read_text(encoding="utf-8"))
    target = WORK / PBR_MANIFEST
    before = installed_digest(target)
    raw = target.read_bytes() if before is not None else b"{}"
    if before is not None and hashlib.sha256(raw).hexdigest() != before:
        raise SystemExit(f"Local change in {target} during manifest merge.")
    existing = json.loads(raw.decode("utf-8-sig"))
    if not isinstance(existing, dict):
        raise SystemExit(f"Expected a PBR manifest object in {target}")
    merged = existing.copy()
    for panel in ("helm", "armor", "gloves", "pants", "boots", "mantle"):
        label = f"munew-dark-soul-{panel}.webp"
        if f"{DARK_SOUL}/{panel}.webp" not in files or label not in entries:
            raise SystemExit(f"Missing Dark Soul albedo or manifest key for {label}")
        if label in merged and merged[label] != entries[label]:
            raise SystemExit(f"Conflicting PBR key {label} in {target}")
        merged[label] = entries[label]
        for channel, suffix in (("normal", "normal"), ("metallicRoughness", "mr"), ("emissive", "emit")):
            name = f"{panel}-{suffix}.webp"
            path = f"munew-dark-soul/{name}"
            if entries[label].get(channel) != path or f"{DARK_SOUL}/{name}" not in files:
                raise SystemExit(f"Unexpected {channel} map for {label}")
            files["Data/PBR/" + path] = files.pop(f"{DARK_SOUL}/{name}")
    stage_dragon_flame(files, merged)
    out = directory / "merged-pbr.json"
    # Leave the user's original formatting intact on subsequent prepares.
    if existing == merged:
        out.write_bytes(raw)
    else:
        out.write_text(json.dumps(merged, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    files[PBR_MANIFEST] = out
    return before


def checkout_patterns(assets, full_data):
    patterns = ["/*", "!/public/game-assets/Music/", "!*.mid", "!*.midi"]
    patterns += [f"!/src/ecs/systems/{name}.ts" for name in REMOVED]
    patterns.append("!/src/libs/mu/unpackTerrainLight.ts")
    if not assets:
        # Keep only the pinned Basis decoder under public for offline KTX2 tests.
        patterns += ["!/Data*/", "!/public/*", "/public/sw.js", "/public/js/", "!/public/js/*",
                     "/public/js/basisTranscoder/1/", "!*.webp", "!*.jpg", "!*.png", "!*.glb"]
    elif not full_data:
        # Match tools/copyData.ts at REV, including the inputs of pack_art.
        # Data-v097d is already runtime-only. Keep all converted game-assets.
        patterns += ["!/Data/*", "/Data/gate.bmd", "/Data/PBR/",
                     "/Data/Local/**/*.[Bb][Mm][Dd]", "/Data/Local/**/*.[Tt][Xx][Tt]"]
        patterns += [f"/Data/{folder}/**/*.[Oo][Zz][JjTt]"
                     for folder in ("Interface", "Effect", "Logo", "Local")]
        patterns += ['/Data/' + path for path in sorted(SUPPLEMENTS)]
        # world55/56 and some Object folders use lower-case names on disk.
        patterns += [
            "/Data/[Ww]orld[0-9]*/mini_map.OZT",
            "/Data/[Ww]orld[0-9]*/[Mm]inimap.bmd",
            "/Data/[Ww]orld[0-9]*/leaf0[12].[Oo][Zz][JjTt]",
            "/Data/[Oo]bject[0-9]*/notice.OZJ",
            "/Data/[Oo]bject[0-9]*/snotice.OZJ",
            "/Data/[Oo]bject[0-9]*/snotice02.OZJ",
            "/Data/Object8/**/wt[0-2][0-9].OZJ", "/Data/Object8/**/wt3[01].OZJ",
            "/Data/Skill/**/gmmzine.OZJ",
        ]
    return patterns


def prepare(source_only, shared_models=False, shared_terrain=False, shared_gear=False, full_data=False,
            shared_core=None, isolate_assets=None, allow_shared_change=()):
    WORK.mkdir(parents=True, exist_ok=True)
    guard.regular(WORK)
    guard.regular(WORK / ".git")
    guard.regular(STATE)
    if not (WORK / ".git").is_dir():
        if any(WORK.iterdir()):
            raise SystemExit(f"Expected an empty directory at {WORK}")
        git("init", "--quiet")
        git("remote", "add", "origin", UPSTREAM)
    if git("remote", "get-url", "origin") != UPSTREAM:
        raise SystemExit(f"Unexpected upstream in {WORK}")

    old = json.loads(STATE.read_text(encoding="utf-8")) if STATE.exists() else {}
    if not old:
        if git("branch", "--list") or any(p.name != ".git" for p in WORK.iterdir()):
            raise SystemExit(f"Move the existing checkout aside before preparing {WORK}")
        git("fetch", "--depth=1", "--filter=blob:none", "origin", REV)
    elif git("rev-parse", "HEAD") != REV:
        raise SystemExit(f"Unexpected checkout in {WORK}")

    # Only expand existing checkouts. Pre-profile asset checkouts were full.
    assets = old.get("assets", False) or not source_only
    had_full = old.get("full_data", old.get("assets", False))
    full_data = had_full or full_data
    decoder = WORK / "public/js/basisTranscoder/1/basis_transcoder.wasm"
    expand_grass = assets and not full_data and not old.get("grass_sources")
    if not old or assets != old["assets"] or full_data != had_full or expand_grass or (not assets and not decoder.is_file()):
        patterns = checkout_patterns(assets, full_data)
        git("sparse-checkout", "set", "--no-cone", "--stdin", stdin="\n".join(patterns) + "\n")
        if not old:
            git("checkout", "--quiet", "--detach", REV)
            # A rejected first build must be retryable without a second checkout.
            publish(STATE, json.dumps(dict(assets=assets, full_data=full_data, files={})).encode())

    with TemporaryDirectory(dir=WORK / ".git") as tmp:
        files = overlay(Path(tmp))
        manifest_base = None
        if assets:
            manifest_base = stage_equipment_pbr(files, Path(tmp))
            key = 'src/libs/mu/localGrass.ts'
            baked = Path(tmp) / 'localGrass.ts'
            exclude = frozenset(guard.read_rules()["independent"])
            bake_grass(WORK / 'public/game-assets', files[key], baked, **({"exclude": exclude} if exclude else {}))
            files[key] = baked
        install(files, old, assets, shared_models, shared_terrain, shared_gear, full_data, shared_core,
                isolate_assets, allow_shared_change, manifest_base=manifest_base)


def installed_digest(target):
    if any((WORK / parent).is_symlink() for parent in target.relative_to(WORK).parents):
        raise SystemExit(f"Unsafe path in {target}. Save it before re-running.")
    try:
        mode = target.lstat().st_mode
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(mode):
        raise SystemExit(f"Unsafe path in {target}. Save it before re-running.")
    return digest(target)


def install(files, old, assets, shared_models=False, shared_terrain=False, shared_gear=False, full_data=False,
            shared_core=None, isolate_assets=None, allow_shared_change=(), *, manifest_base=None):
    previous = old.get("files", {})
    hashes = {name: digest(p) for name, p in files.items()}
    staged = set(git("diff", "--cached", "--no-renames", "--name-only", "-z", "HEAD").split("\0"))
    updates = {}
    for name in files:
        target = WORK / name
        if name in staged:
            raise SystemExit(f"Staged change in {target}. Save it before re-running.")
        current = installed_digest(target)
        if name == PBR_MANIFEST and current != manifest_base:
            raise SystemExit(f"Local change in {target} during manifest merge.")
        if current == hashes[name]:
            continue
        updates[name] = current
        # A new overlay may replace an untouched upstream file on an upgrade.
        # Reject changes in either the working tree or the staging area.
        # stage_equipment_pbr preserved unrelated keys and rejected conflicting ones.
        changed = name != PBR_MANIFEST and old and current is not None and current != previous.get(name)
        if changed and name not in previous:
            changed = (not git("ls-files", "--", name) or
                       bool(git("diff", "--name-only", "HEAD", "--", name)))
        if changed:
            raise SystemExit(f"Local change in {target}. Save it before re-running.")
    shared_gear = assets and (shared_gear or old.get("shared_gear", False))
    shared_terrain = assets and (shared_terrain or old.get("shared_terrain", False))
    shared_models = assets and (shared_models or old.get("shared_models", False))
    if shared_core is None:
        shared_core = old.get("shared_core", False)
    shared_core = assets and shared_core
    if isolate_assets is None:
        isolate_assets = old.get("isolate_assets", True)
    settings = dict(assets=assets, full_data=full_data, files=hashes, grass_sources=assets, isolate_assets=isolate_assets,
                    shared_models=shared_models, shared_terrain=shared_terrain,
                    shared_gear=shared_gear, shared_core=shared_core)
    if assets:
        deleted = git("ls-files", "--deleted", "-z", "--", "Data", "public/game-assets", "public/items", "public/packs").split("\0")
        removed = [path.removeprefix("public/") for path in deleted if path]
        snapshot, _, problems = guard.inspect(WORK, allow_shared_change, removed, overlay=files)
        guard.require_clean(problems)
        # These maps and self-contained models are installed after preflight.
        for name in updates:
            if name in DRAGON_MODELS or name.startswith(("Data/PBR/munew-dark-soul/", "Data/PBR/munew-dragon-flame/")):
                snapshot["files"][name.removeprefix("public/")] = hashes[name]
        exclude = frozenset(snapshot["rules"]["independent"])
        skip = {"exclude": exclude} if exclude else {}
        options = dict(isolated=isolate_assets, **skip)
        # Keep explicitly referenced raw copies even if a wrapper is byte-identical.
        keep = set(snapshot["references"]) | exclude | set(snapshot["rules"]["ids"].values())
        settings["keep_world_files"] = sorted(k for k in keep if k.startswith("game-assets/World"))
        settings["keep_hd_files"] = sorted(k for k in keep if k.startswith("packs/") and
                                           (k in exclude or k in snapshot["rules"]["ids"].values() or
                                            any("#" not in o for o in snapshot["references"].get(k, []))))
        # The asset scan can take minutes. Recheck only planned writes before
        # publishing anything, so an editor save during the scan survives.
        for name, before in updates.items():
            if installed_digest(WORK / name) != before:
                raise SystemExit(f"Local change in {WORK / name}. Save it before re-running.")
        publish(WORK / guard.PENDING, b"Preparing S6 assets")
    for name in updates:
        target = WORK / name
        target.parent.mkdir(parents=True, exist_ok=True)
        if name == PBR_MANIFEST:
            publish(target, files[name].read_bytes())
        else:
            shutil.copyfile(files[name], target)
    if assets:
        if guard.PLAYER in exclude:
            pack_rig(WORK, disabled=True)
        else:
            pack_rig(WORK)
        pack_art(WORK, **skip)
        textures = pack_gear(WORK, **options) if shared_gear else None
        if shared_terrain:
            pack_terrain(WORK, **options)
        # Rebuild once on opt-out to retire any previously generated core chunks.
        if shared_models or shared_core or old.get("shared_core"):
            if textures and not isolate_assets:
                options.update(gear_textures=textures)
            if shared_core or not shared_models:
                options.update(core=shared_core, scene=shared_models)
            pack_models(WORK, **options)
        guard.save(WORK, snapshot)
    publish(STATE, json.dumps(settings).encode())
    if assets:
        (WORK / guard.PENDING).unlink()
    print(f"Ready: {WORK} ({len(files)} MuNew files, assets={assets}, full_data={full_data})")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    scope = parser.add_mutually_exclusive_group()
    scope.add_argument("--source-only", action="store_true", help="skip large client assets")
    scope.add_argument("--full-data", action="store_true", help="also fetch original S6 conversion inputs")
    parser.add_argument("--shared-models", action="store_true",
                        help="generate the lossless S6 prop, monster and NPC cache")
    parser.add_argument("--shared-core", action=argparse.BooleanOptionalAction,
                        help="generate S6 pre-download caches for Item, Effect, Skill and Logo")
    parser.add_argument("--shared-terrain", action="store_true",
                        help="generate the optional S6 terrain and grass cache")
    parser.add_argument("--shared-gear", action="store_true",
                        help="generate the optional lossless S6 armour set cache")
    parser.add_argument("--isolate-assets", action=argparse.BooleanOptionalAction,
                        help="keep each S6 model and texture independent (default on)")
    parser.add_argument("--allow-shared-change", action="append", default=[], metavar="PATH",
                        help="intentionally change this shared external file for all owners this run")
    args = parser.parse_args()
    if args.source_only and (args.shared_models or args.shared_terrain or args.shared_gear or
                             args.shared_core is not None or args.isolate_assets is not None or args.allow_shared_change):
        parser.error("asset cache options require runtime assets")
    try:
        prepare(args.source_only, args.shared_models, args.shared_terrain, args.shared_gear, args.full_data,
                args.shared_core, args.isolate_assets, args.allow_shared_change)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")

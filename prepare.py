"""Prepare a disposable upstream checkout with the MuNew source changes."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "client"
WORK = ROOT / "runtime" / "client"
UPSTREAM = "https://github.com/Ignies/OpenMu-Client-Babylon.git"
REV = "41147b8171fae04825eb6ad59b0b6a973cf928f3"
STATE = WORK / ".git" / "munew.json"
REMOVED = ("characterLightSystem", "monsterGlowSystem", "monsterVisualSystem")


def git(*args, stdin=None):
    return subprocess.run(["git", "-C", str(WORK), *args], check=True,
                          text=True, input=stdin, stdout=subprocess.PIPE).stdout.strip()


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def prepare(source_only):
    WORK.mkdir(parents=True, exist_ok=True)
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

    # Never shrink a previously populated checkout on a source-only run.
    assets = old.get("assets", False) or not source_only
    if not old or assets != old["assets"]:
        patterns = ["/*", "!/public/game-assets/Music/", "!*.mid", "!*.midi"]
        patterns += [f"!/src/ecs/systems/{name}.ts" for name in REMOVED]
        if not assets:
            patterns += ["!/Data*/", "!/public/", "!*.webp", "!*.jpg", "!*.png", "!*.glb"]
        git("sparse-checkout", "set", "--no-cone", "--stdin", stdin="\n".join(patterns) + "\n")
        if not old:
            git("checkout", "--quiet", "--detach", REV)

    files = {p.relative_to(SOURCE).as_posix(): p for p in (SOURCE / "src").rglob("*.ts")}
    previous = old.get("files", {})
    hashes = {name: digest(p) for name, p in files.items()}
    for name in files:
        target = WORK / name
        if target.is_symlink() or (old and target.is_file() and digest(target) not in
                                  (previous.get(name), hashes[name])):
            raise SystemExit(f"Local change in {target}. Save it before re-running.")
    for name, p in files.items():
        target = WORK / name
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.exists() or digest(target) != hashes[name]:
            shutil.copyfile(p, target)
    STATE.write_text(json.dumps({"assets": assets, "files": hashes}), encoding="utf-8")
    print(f"Ready: {WORK} ({len(files)} MuNew files, assets={assets})")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-only", action="store_true", help="skip large client assets")
    prepare(parser.parse_args().source_only)

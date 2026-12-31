"""Inspect the local S6 source assets and guard the prepared cache boundary."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import stat
import struct
import sys

import asset_refs
from art import publish
from asset_refs import _checked as regular

ROOT = Path(__file__).resolve().parent
RULES = ROOT / 'asset-rules.json'
STATE = '.git/munew-assets.json'
PENDING = '.git/munew-assets.pending'
EXTENSIONS = asset_refs.REFERENCED + ('.bin', '.map')
HD = ('upscaled-512', 'upscaled-1024')
HD_TABLES = {f'packs/{pack}/pack.json' for pack in HD}
PLAYER = 'game-assets/Player/player.glb'


def inventory(client, *, indexed=None):
    result, linked = {}, {}

    def record(path, name, info):
        if not stat.S_ISREG(info.st_mode) or '\\' in name or ':' in name:
            raise ValueError(f'Unsafe asset: {name}')
        if info.st_nlink > 1:
            other = linked.setdefault((info.st_dev, info.st_ino), name)
            if other != name:
                raise ValueError(f'Hard-linked sources {other} and {name}. Make separate copies first.')
        digest = hashlib.sha256()
        with path.open('rb') as stream:
            if indexed is not None and name.lower().endswith(asset_refs.MODEL):
                try:
                    indexed[name] = asset_refs.links(name, stream)
                except (ValueError, OSError, struct.error, RecursionError) as exc:
                    raise ValueError(f'Cannot scan {name}: {exc}') from exc
                stream.seek(0)
            for block in iter(lambda: stream.read(1 << 20), b''):
                digest.update(block)
        if indexed is not None and name in indexed and asset_refs.version(info) != asset_refs.version(path.lstat()):
            raise ValueError(f'Model changed during scan: {name}')
        result[name] = digest.hexdigest()

    public = client / 'public'
    index = regular(public / 'packs/index.json')
    if index.exists():
        record(index, 'packs/index.json', index.lstat())
    for name in ('game-assets', 'Data', 'items', *(f'packs/{pack}' for pack in HD)):
        folder = (client if name == 'Data' else public) / name
        extensions = asset_refs.TEXTURE if name.startswith(('packs/', 'items')) else EXTENSIONS
        for key, path, info in asset_refs.files(folder, name + '/'):
            if path.name.lower().endswith(extensions) or key in HD_TABLES:
                record(path, key, info)
    return result


def hd_references(client, files, refs):
    def read(path):
        data = client / 'public' / path
        if data.stat().st_size > 2 << 20:
            raise ValueError(f'Oversized {path}')
        return json.loads(data.read_text(encoding='utf8'))

    index = 'packs/index.json'
    if index in files:
        doc = read(index)
        packs = doc.get('packs') if isinstance(doc, dict) else None
        if not isinstance(packs, list):
            raise ValueError(f'Invalid pack index in {index}')
        for item in packs:
            if isinstance(item, dict) and item.get('id') in HD:
                refs.setdefault('packs/' + item['id'] + '/pack.json', []).append(index)
    for pack in HD:
        directory = 'packs/' + pack + '/'
        path = directory + 'pack.json'
        if path not in files:
            continue
        doc = read(path)
        images = doc.get('textures') if isinstance(doc, dict) else None
        if not isinstance(images, dict) or not all(isinstance(n, str) for n in images.values()):
            raise ValueError(f'Invalid texture table in {path}')
        for label, name in images.items():
            refs.setdefault(directory + name, []).append(path + '#' + label)


def read_rules():
    rules = json.loads(regular(RULES).read_text(encoding='utf8'))
    if not isinstance(rules, dict) or rules.keys() != {'ids', 'independent', 'references'}:
        raise ValueError('Expected ids, independent and references in asset-rules.json')
    ids, exclude, refs = rules['ids'], rules['independent'], rules['references']
    if (not isinstance(ids, dict) or not isinstance(refs, dict)
            or any(not key.strip() or '/' in key for key in [*ids, *refs])
            or not all(isinstance(value, str) for value in ids.values())
            or not all(isinstance(seq, list) and all(isinstance(item, str) for item in seq)
                       for seq in [exclude, *refs.values()])):
        raise ValueError('Invalid asset rules. Use names for keys and exact S6 paths for values.')
    return rules


def previous(client):
    path = regular(client / STATE)
    if not path.exists():
        settings = regular(client / '.git/munew.json')
        if settings.is_file():
            config = json.loads(settings.read_text(encoding='utf8'))
            if config.get('assets') and 'isolate_assets' in config:
                raise ValueError(f'Missing asset snapshot. Restore {path} before editing.')
        return {}
    old = json.loads(path.read_text(encoding='utf8'))
    if (not isinstance(old, dict) or old.get('version') != 1 or not isinstance(old.get('files'), dict)
            or not isinstance(old.get('references'), dict)
            or not all(isinstance(v, list) and all(isinstance(o, str) for o in v)
                       for v in old['references'].values())
            or not all(isinstance(h, str) and re.fullmatch('[0-9a-f]{64}', h) for h in old['files'].values())):
        raise ValueError(f'Invalid asset snapshot: {path}')
    return old


def inspect(client, allow=(), deleted=(), *, overlay=None):
    """Compare source files, never generated bundles or other models' equal bytes."""
    client = regular(Path(client))
    if not client.is_dir():
        raise ValueError(f'Missing checkout {client}. Run prepare.py first.')
    regular(client / PENDING)
    rules, old = read_rules(), previous(client)
    prior, indexed = old.get('files', {}), {}
    files = inventory(client, indexed=indexed)
    known = set(prior) | set(deleted)
    refs = asset_refs.scan(client, known | files.keys(), overlay=overlay, indexed=indexed)
    hd_references(client, files, refs)
    for key, targets in rules['references'].items():
        for target in set(targets):
            refs.setdefault(target, []).append('rule:' + key)
    for owners in refs.values():
        owners.sort()
    changed = sorted(name for name in files.keys() & prior.keys() if files[name] != prior[name])
    diff = dict(added=sorted(files.keys() - prior.keys()), changed=changed,
                deleted=sorted(prior.keys() - files.keys()))
    problems = []
    required = set(rules['independent']) | set(rules['ids'].values())
    for name in sorted(required - files.keys()):
        problems.append(f'Unknown asset in {RULES.name}: {name}')
    # A sparse checkout can omit optional assets mentioned in the upstream code.
    # Never allow a previously available target to disappear under a live owner.
    for target, owners in sorted(refs.items()):
        if target not in files and (target in known or any(not o.startswith('src/') for o in owners)):
            problems.append(f'Missing {target} used by {", ".join(owners)}')
    # Shared immutable *copies* are safe to edit. A shared external URI or
    # buffer is a real dependency. Require a fork or a one-run explicit opt-in.
    # Changing the original before forking it can still alter a remaining
    # owner's appearance, even when that owner is now alone.
    before = old.get('references', {})
    shared = {name for name in changed if not name.lower().endswith(asset_refs.MODEL)
              and refs.get(name) and (len(refs[name]) > 1 or len(before.get(name, [])) > 1)}
    for name in sorted(shared - set(allow)):
        problems.append(f'Shared change to {name} affects {", ".join(refs[name])}. '
                        'Fork the texture or pass --allow-shared-change for this path.')
    for name in sorted(set(allow) - shared):
        problems.append(f'No shared change matches {name}')
    state = dict(version=1, files=files, rules=rules, references=refs)
    return state, diff, problems


def require_clean(problems):
    if problems:
        raise ValueError('\n'.join(problems))


def verify(client):
    if regular(client / PENDING).exists():
        raise ValueError('Asset preparation did not complete. Re-run prepare.py.')
    state, diff, problems = inspect(client)
    require_clean(problems)
    old = previous(client)
    if state != old:
        changes = sum(map(len, diff.values()))
        raise ValueError(f'Stale or missing asset snapshot ({changes} source changes). Re-run prepare.py.')
    return state


def save(client, state):
    publish(client / STATE, json.dumps(state, sort_keys=True, separators=(',', ':')).encode())


def impact(client, state, name):
    rules = state['rules']
    name = rules['ids'].get(name, name)
    refs = state['references']
    if name not in state['files'] and name not in refs and name not in previous(client).get('files', {}):
        raise ValueError(f'Unknown asset or ID: {name}')
    dependencies = sorted(path for path, owners in refs.items()
                          if name in owners or any(o.startswith(name + '#') for o in owners))
    copies = {}
    if name.lower().endswith(asset_refs.MODEL):
        copies = {sha: owners for sha, owners in asset_refs.embedded(client, state['files']).items()
                  if name in owners and len(owners) > 1}
    protected = name in rules['independent'] or name in rules['ids'].values()
    return dict(path=name, usedBy=refs.get(name, []), dependsOn=dependencies,
                deleteBlocked=bool(refs.get(name) or protected), equalEmbeddedImages=copies)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('status', 'impact', 'check', 'verify'))
    parser.add_argument('path', nargs='?', help='source path or asset ID for impact')
    parser.add_argument('--client', type=Path, default=ROOT / 'runtime/client')
    args = parser.parse_args()
    if bool(args.path) != (args.command == 'impact'):
        parser.error('Only impact takes a path or ID')
    if args.command == 'verify':
        state = verify(args.client)
        print(f'Verified {len(state["files"])} S6 source assets')
        return
    state, diff, problems = inspect(args.client)
    if args.command == 'impact':
        result = impact(args.client, state, args.path)
    elif args.command == 'check':
        require_clean(problems)
        print(f'Checked {len(state["files"])} S6 source assets')
        return
    else:
        old = previous(args.client)
        result = dict(**diff, problems=problems, rulesChanged=old.get('rules') != state['rules'],
                      prepared=old == state and not (args.client / PENDING).exists())
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError) as exc:
        sys.exit(str(exc))

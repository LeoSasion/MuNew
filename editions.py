"""Partition a MuNew build by game edition, installed languages and optional HD packs."""
import argparse
from collections import defaultdict
import gzip
import hashlib
import json
from pathlib import Path
import re
import tempfile
import zipfile
import zlib

import regions
import release
from release import check, location

FORMAT = 'munew-editions-1'
INDEX = 'editions.json'
SUFFIX = {'s6': '', 'v097d': '-v097d'}
LANG = re.compile('[A-Z][a-z]{2}')
S6 = {'munew-models', 'munew-gear', 'munew-sprites', 'munew-terrain', 'packs'}
HD = {'upscaled-512': 'hd-512', 'upscaled-1024': 'hd-1024'}
HD_INDEX = 'packs/index.json'


def catalog_name(edition):
    return 'assets-index' + SUFFIX[edition] + '.json'


def encode(value):
    return json.dumps(value, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()


def document(path):
    check(location(path).is_file() and path.stat().st_size <= release.MAX_INDEX, f'Invalid index: {path}')
    data = json.loads(path.read_bytes())
    check(isinstance(data, dict), f'Invalid index: {path}')
    return data


def languages(catalog):
    groups = catalog.get('groups')
    check(isinstance(groups, list) and groups, 'Missing download groups')
    names, result = set(), set()
    for group in groups:
        check(isinstance(group, dict) and isinstance(group.get('id'), str) and
              isinstance(group.get('kind'), str) and group['id'] not in names and
              isinstance(group.get('dirs'), list), 'Invalid or duplicate group')
        names.add(group['id'])
        if group.get('kind') == 'language':
            lang = group['id'].removeprefix('language:')
            check(group['id'] == 'language:' + lang and LANG.fullmatch(lang) and lang != 'Eng',
                  'Invalid optional language')
            result.add(lang)
        elif result and catalog.get('modelList'):
            # Group numbers in models-index-* are absolute. The build sorts
            # languages last so removing them cannot shift a model reference.
            raise ValueError('Language groups must follow the model groups')
    check(any(g.get('kind') == 'core' for g in groups), 'Missing required download group')
    return result


def hd_entries(index):
    entries = index.get('packs')
    check(isinstance(entries, list) and all(isinstance(p, dict) and
          isinstance(p.get('id'), str) for p in entries), 'Invalid HD pack list')
    ids = [p['id'] for p in entries if p['id'] in HD]
    check(len(set(ids)) == len(ids), 'Duplicate HD pack')
    return ids


def hd_packages(root, files):
    """Separate only local stock packs. Custom packs stay with S6."""
    if HD_INDEX not in files:
        return
    ids = hd_entries(document(root / HD_INDEX))
    if ids:
        yield 'hd-index'
    for name in ids:
        prefix = 'packs/' + name + '/'
        manifest = document(root / prefix / 'pack.json')
        textures = manifest.get('textures')
        check(manifest.get('id') == name and isinstance(textures, dict), f'Invalid HD manifest for {name}')
        for path in textures.values():
            check(prefix + release.safe(path) in files, f'Missing HD file for {name}: {path}')
        hint = manifest.get('muHD')
        if hint is not None:
            check(isinstance(hint, list) and len(hint) == 3 and hint[0] == 2 and isinstance(hint[1], str)
                  and re.fullmatch('[0-9a-f]{64}', hint[1]) and type(hint[2]) is int
                  and files.get(prefix + 'mu-hd-' + hint[1] + '.bin') == (hint[2], hint[1]),
                  f'Missing or stale HD transfer index for {name}')
        yield HD[name]


def owner(path, packs):
    """Include English, shared tables and unknown localizations in their edition."""
    parts = path.split('/')
    if parts[0] == 'packs-v097d':
        return 'v097d'
    if parts[0] == 'packs' and 'hd-index' in packs:
        if path in (HD_INDEX, HD_INDEX + '.gz', HD_INDEX + '.br'):
            return 'hd-index'
        if len(parts) > 1 and HD.get(parts[1]) in packs:
            return HD[parts[1]]
    if parts[0] in S6:
        return 's6'
    for key, suffix in SUFFIX.items():
        if parts[0] == 'Data' + suffix:
            if (len(parts) >= 3 and parts[1] == 'Local' and LANG.fullmatch(parts[2])
                    and key + '-' + parts[2] in packs):
                return key + '-' + parts[2]
            return key
        if parts[0] == 'game-assets' + suffix:
            return key
        # Avoid invalidating the entire edition when one locale's update hash changes.
        if path in (catalog_name(key), catalog_name(key) + '.gz', catalog_name(key) + '.br'):
            return key + '-index'
    return 'common'


def dependencies(root, files, catalogs, packs):
    """Check local rows and assign generated downloads to their actual consumers."""
    used = defaultdict(set)

    def claim(ref, prefix, ext, consumer, digits=64):
        check(isinstance(ref, list) and len(ref) >= 2 and isinstance(ref[0], str) and
              re.fullmatch(f'[0-9a-f]{{{digits}}}', ref[0]) and type(ref[1]) is int, 'Invalid auxiliary index')
        name = prefix + ref[0] + ext
        check(name in files and files[name][0] == ref[1] and files[name][1].startswith(ref[0]),
              f'Missing or stale auxiliary index: {name}')
        used[name].add(consumer)
        return name

    def validate(path, size, consumer, updates=None):
        check(path.startswith('./'), f'Expected local asset path: {path}')
        name = release.safe(path[2:])
        check(type(size) is int and name in files and files[name][0] == size, f'Missing or stale asset: {name}')
        check(owner(name, packs) in ('common', consumer), f'Cross-package reference: {name}')
        if updates is not None:
            # Mirror attachUpdates. Reuse the inventory hash for small files,
            # including empty files with exactly one revision record.
            if size <= release.BLOCK:
                updates.update(bytes.fromhex(files[name][1][:32]))
            else:
                with (root / name).open('rb') as src:
                    for _, block in release.read_blocks(src, size):
                        updates.update(hashlib.sha256(block).digest()[:16])

    for key, catalog in catalogs.items():
        if 'modelList' in catalog:
            claim(catalog['modelList'], 'models-index-', '.bin', key)
        for entry in catalog.get('variants', []):
            check(isinstance(entry, list) and len(entry) >= 2 and isinstance(entry[0], str), 'Invalid variant')
            validate(entry[0], entry[1], key)
        for group in catalog['groups']:
            consumer = key
            if group['kind'] == 'language':
                consumer += '-' + group['id'].split(':')[1]
            updates = None
            if 'updates' in group:
                claim(group['updates'], 'updates-', '.bin', consumer)
                updates = hashlib.sha256()
            dirs = group['dirs']
            if 'iconList' in group:
                check(group['kind'] == 'icons' and not dirs, 'Invalid detached icons group')
                name = claim(group['iconList'], 'items-index-', '.json', consumer, 32)
                check(files[name][0] <= 8 << 20, 'Oversized icon index')
                dirs = json.loads((root / name).read_bytes())
            check(isinstance(dirs, list), 'Invalid directory table')
            count = 0
            for folder, rows in dirs:
                check(isinstance(folder, str) and folder.endswith('/') and isinstance(rows, list),
                      'Invalid asset directory')
                count += len(rows)
                for row in rows:
                    check(isinstance(row, list) and len(row) >= 2 and isinstance(row[0], str),
                          'Invalid download row')
                    path = folder + row[0]
                    validate(path, row[1], consumer, updates)
                    if len(row) > 2 and row[2]:
                        validate(path + '.gz', row[2], consumer, updates)
            check(count == group.get('files', count), f'Wrong asset count for {group["id"]}')
            if updates is not None:
                check(updates.hexdigest() == group['updates'][0], f'Stale update hashes for {group["id"]}')
    result = {}
    for name, users in used.items():
        editions = {user.split('-')[0] for user in users}
        result[name] = next(iter(users)) if len(users) == 1 else (
            next(iter(editions)) if len(editions) == 1 else 'common')
    return result


def partition(root):
    files, dirs = release.inventory(root)
    check('index.html' in files, 'Expected a production build')
    catalogs = {key: document(root / catalog_name(key)) for key in SUFFIX if catalog_name(key) in files}
    check(catalogs, 'Missing assets index')
    groups = {'common': ({}, set())}
    for hd in hd_packages(root, files):
        check('s6' in catalogs, 'Missing S6 catalog for HD packs')
        groups[hd] = ({}, set())
    for key, catalog in catalogs.items():
        groups[key] = ({}, set())
        groups[key + '-index'] = ({}, set())
        for lang in sorted(languages(catalog)):
            groups[key + '-' + lang] = ({}, set())
    shared = dependencies(root, files, catalogs, groups)
    for name in (*dirs, *files):
        base = name.removesuffix('.gz').removesuffix('.br')
        key = shared.get(base) or owner(name, groups)
        check(key in groups, f'Missing matching assets index for {name}')
        members, folders = groups[key]
        if name in files:
            members[name] = files[name]
        else:
            folders.add(name)
        parent = name.rpartition('/')[0]
        while parent and parent not in folders:
            folders.add(parent)
            parent = parent.rpartition('/')[0]
    for key, (members, folders) in groups.items():
        yield key, members, sorted(folders)


def pack(source, output, *, model_replay=False):
    with regions.destination(source, output) as (root, target):
        packs = {}
        for key, files, dirs in partition(root):
            path = target / (key + '.mu')
            release.pack(root, path, selection=(files, dirs), model_replay=model_replay)
            size = path.stat().st_size
            packs[key] = dict(bytes=size, sha256=regions.checksum(path, size),
                              unpacked=sum(n for n, _ in files.values()))
        (target / INDEX).write_bytes(encode(dict(format=FORMAT, packs=packs)))


def read_index(root):
    data = document(root / INDEX)
    packs = data.get('packs')
    check(data.get('format') == FORMAT and isinstance(packs, dict) and 'common' in packs and
          any(k in packs for k in SUFFIX), 'Invalid edition index')
    check(all(key + '-index' in packs for key in SUFFIX if key in packs), 'Missing edition catalog')
    check(('hd-index' in packs) == bool(set(HD.values()).intersection(packs)) and
          ('hd-index' not in packs or 's6' in packs), 'Missing HD catalog or edition')
    total = 0
    for key, entry in packs.items():
        version, _, lang = key.partition('-')
        check(key in ('common', 'hd-index') or key in HD.values() or key in SUFFIX or
              (version in SUFFIX and version in packs and
               (lang == 'index' or LANG.fullmatch(lang) and lang != 'Eng')),
              f'Invalid package: {key}')
        check(isinstance(entry, dict), 'Invalid package record')
        size, sha, length = (entry.get(k) for k in ('bytes', 'sha256', 'unpacked'))
        check(type(size) is int and size > 0 and isinstance(sha, str) and re.fullmatch('[0-9a-f]{64}', sha)
              and type(length) is int and 0 <= length <= release.MAX_TREE - total, 'Invalid package record')
        total += length
    return packs


def selection(packs, edition=None, languages=None, hd=None):
    check(edition is None or edition in SUFFIX and edition in packs, 'Unknown edition')
    chosen = {key for key in SUFFIX if key in packs and edition in (None, key)}
    catalogs = {key + '-index' for key in chosen}
    available = {k for k in packs if '-' in k and k.partition('-')[0] in chosen} - catalogs
    if languages is not None:
        wanted = set(languages) - {'Eng'}
        check(wanted <= {key.partition('-')[2] for key in available}, 'Unavailable language')
        available = {key for key in available if key.partition('-')[2] in wanted}
    textures = []
    if 's6' in chosen and 'hd-index' in packs:
        textures.append('hd-index')
        textures.extend(key for key in HD.values() if key in packs and hd in (None, key[3:]))
    check(hd in (None, 'original') or 'hd-' + hd in textures, 'Unavailable HD pack')
    return ['common', *sorted(chosen), *sorted(catalogs), *sorted(available), *textures]


def rewrite(path, data):
    # Only replace files in a fresh restore. Never leave a stale precompressed
    # response at a URL whose contents have changed.
    if path.read_bytes() == data:
        return
    gz = path.with_name(path.name + '.gz')
    check(not path.with_name(path.name + '.br').exists(), f'Rebuild without Brotli sidecar for {path.name}')
    if gz.exists():
        with gzip.open(gz, 'rb') as src:
            check(src.read(path.stat().st_size + 1) == path.read_bytes(), f'Stale sidecar: {gz.name}')
        gz.write_bytes(gzip.compress(data, mtime=0))
    path.write_bytes(data)


def project(target, packs, selected, *, restricted=False):
    installed = [key for key in SUFFIX if key in selected]
    if 's6' in installed and (target / HD_INDEX).exists():
        path = target / HD_INDEX
        index = document(path)
        ids = hd_entries(index)
        check({HD[name] for name in ids} == set(HD.values()).intersection(packs), 'Incomplete HD table')
        keep = [p for p in index['packs'] if p['id'] not in HD or HD[p['id']] in selected]
        if len(keep) != len(index['packs']):
            rewrite(path, encode(dict(index, packs=keep)))
    tags = [f'<meta name="munew-editions" content="{" ".join(installed)}">']
    for key in installed:
        path = target / catalog_name(key)
        catalog = document(path)
        all_languages = languages(catalog)
        expected = {k.partition('-')[2] for k in packs if k.startswith(key + '-') and k != key + '-index'}
        check(all_languages == expected, f'Incomplete language table for {key}')
        keep = {lang for lang in all_languages if key + '-' + lang in selected}
        codes = ' '.join(['Eng', *sorted(keep)])
        tags.append(f'<meta name="munew-languages-{key}" content="{codes}">')
        if keep != all_languages:
            catalog['groups'] = [g for g in catalog['groups'] if g['kind'] != 'language'
                                 or g['id'].removeprefix('language:') in keep]
            catalog.pop('built', None)
            stamp = hashlib.sha256(encode(catalog)).hexdigest()[:32]
            rewrite(path, encode(dict(built=stamp, **catalog)))
    if not restricted:
        return  # An unfiltered restore must remain byte-identical.
    page = target / 'index.html'
    check(page.stat().st_size <= release.MAX_INDEX, 'Oversized entry page')
    html = page.read_bytes()
    check(b'</head>' in html and b'name="munew-editions"' not in html, 'Expected an original Vite entry page')
    if 's6' not in installed:
        html = re.sub(rb'<meta name="munew-terrain-gzip" content="[0-9 ]*">', b'', html)
    rewrite(page, html.replace(b'</head>', ''.join(tags).encode() + b'</head>', 1))


def unpack(source, output, *, edition=None, languages=None, hd=None):
    with regions.destination(source, output) as (root, target):
        packs = read_index(root)
        selected = selection(packs, edition, languages, hd)
        with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
            part = Path(tmp) / 'part'
            for key in selected:
                entry = packs[key]
                archive = root / (key + '.mu')
                check(regions.checksum(archive, entry['bytes']) == entry['sha256'], f'Damaged archive: {key}')
                release.unpack(archive, part)
                check(regions.merge(part, target) == entry['unpacked'], f'Wrong restored size: {key}')
        project(target, packs, selected, restricted=edition is not None or languages is not None)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='mode', required=True)
    build = commands.add_parser('pack')
    build.add_argument('dist')
    build.add_argument('new_dir')
    build.add_argument('--model-replay', action='store_true', help='Rebuild verified model cache bodies')
    for action in ('list', 'unpack'):
        cmd = commands.add_parser(action)
        cmd.add_argument('packages')
        if action == 'unpack':
            cmd.add_argument('new_dist')
        else:
            cmd.add_argument('--sizes', action='store_true', help='Report selected and full archive bytes as JSON')
        cmd.add_argument('--edition', choices=list(SUFFIX), help='All available editions by default')
        cmd.add_argument('--languages', nargs='+', metavar='CODE', help='Eng always included, all by default')
        cmd.add_argument('--hd', choices=['original', '512', '1024'], help='Local S6 stock textures, all by default')
    args = parser.parse_args()
    try:
        if args.mode == 'pack':
            pack(args.dist, args.new_dir, model_replay=args.model_replay)
        elif args.mode == 'list':
            root = location(args.packages)
            packs = read_index(root)
            selected = selection(packs, args.edition, args.languages, args.hd)
            names = [INDEX, *(key + '.mu' for key in selected)]
            if args.sizes:
                index = (root / INDEX).stat().st_size
                full = index + sum(p['bytes'] for p in packs.values())
                required = index + sum(packs[key]['bytes'] for key in selected)
                print(json.dumps(dict(files=names, fullBytes=full, selectedBytes=required,
                                      savedBytes=full-required, savedPercent=round(100*(full-required)/full, 2))))
            else:
                print(*names, sep='\n')
        else:
            unpack(args.packages, args.new_dist, edition=args.edition, languages=args.languages, hd=args.hd)
    except (OSError, ValueError, TypeError, KeyError, EOFError, RecursionError, zipfile.BadZipFile, zlib.error) as e:
        parser.error(str(e))


if __name__ == '__main__':
    main()

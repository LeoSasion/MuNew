"""Offline edition and language installs with real archive and revision checks."""
import gzip
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import editions
import release
from tests.test_regions import snapshot


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(value):
    return json.dumps(value, separators=(',', ':'), ensure_ascii=False).encode()


class Editions(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.source = self.root / 'dist'
        self.packs = self.root / 'packs'
        self.target = self.root / 'restored'
        self.write('index.html', b'<head><meta name="munew-terrain-gzip" content="1 2"></head><body></body>')
        self.write('assets/script.js', b'app')
        self.write('custom/keep.txt', b'custom')
        self.write('packs/index.json', b'{"packs":[]}')
        (self.source / 'Data-v097d/empty/sub').mkdir(parents=True)
        self.write('munew-sprites/only.png', b'dummy')
        self.icons = self.group('icons', 'items', 'chair.png', b'chair')
        raw = encode(self.icons['dirs'])
        self.icon_path = 'items-index-' + digest(raw)[:32] + '.json'
        self.write(self.icon_path, raw)
        self.icons.update(iconList=[digest(raw)[:32], len(raw)], dirs=[])
        self.en = self.group('core', 'Data/Local/Eng', 'a.txt', b'table')
        self.en_old = self.group('core', 'Data-v097d/Local/Eng', 'a.txt', b'table')
        self.zh = self.group('language:Chi', 'Data/Local/Chi', 'a.txt', '中文'.encode(), compress=True)
        self.fr = self.group('language:Fre', 'Data/Local/Fre', 'a.txt', b'bonjour')
        self.map = self.group('map:1', 'game-assets/Object1', 'prop.glb', b'ab' * 66000)
        self.write('game-assets-v097d/Player/player.glb', b'old model')
        self.write('Data/Local/Custom/keep.txt', b'not a language group')
        self.write('Data/Local/Chi/custom.txt', b'also installed with Chi')
        self.write('Data/Local/Fre/extra.bmd', b'only for Fre')
        graph = b'[0,[["./munew-models/Object1.json",2],["./munew-models/test.bin",1]],[[2,0,0,0,1]]]'
        self.write('munew-models/Object1.json', b'{}')
        self.write('munew-models/test.bin', b'm')
        packed = gzip.compress(graph, mtime=0)
        self.graph = 'models-index-' + digest(packed) + '.bin'
        self.write(self.graph, packed)
        self.s6 = dict(groups=[self.en, self.icons, self.map, self.zh, self.fr], variants=[],
                       sidecars=True, modelList=[digest(packed), len(packed), len(graph)])
        self.old = dict(groups=[self.en_old, self.icons], variants=[], sidecars=False)
        self.catalog()

    def write(self, name, data):
        path = self.source / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def group(self, key, folder, filename, raw, compress=False):
        name = folder + '/' + filename
        self.write(name, raw)
        row = [filename, len(raw)]
        content = [raw]
        if compress:
            compressed = gzip.compress(raw, mtime=0)
            self.write(name + '.gz', compressed)
            row.append(len(compressed))
            content.append(compressed)
        table = b''.join(hashlib.sha256(part[i:i+release.BLOCK]).digest()[:16]
                         for part in content for i in range(0, max(1, len(part)), release.BLOCK))
        self.write('updates-' + digest(table) + '.bin', table)
        return dict(id=key, kind=key.split(':')[0], dirs=[['./' + folder + '/', [row]]],
                    files=1, bytes=len(raw), transfer=len(content[-1]), updates=[digest(table), len(table)])

    def catalog(self):
        for name, data in [('assets-index.json', self.s6), ('assets-index-v097d.json', self.old)]:
            self.write(name, encode(dict(built=digest(encode(data))[:32], **data)))

    def hd_fixtures(self):
        info = [{'id': name} for name in ['upscaled-512', 'custom', 'upscaled-1024']]
        index = encode({'packs': info, 'other': 12})
        self.write('packs/index.json', index)
        self.write('packs/index.json.gz', gzip.compress(index, mtime=0))
        self.write('packs/custom/pack.json', b'{}')
        for name in editions.HD:
            base = 'packs/' + name + '/'
            self.write(base + 'item.webp', name.encode())
            self.write(base + 'copy.webp', name.encode())
            data = encode([1, [[digest(name.encode()), len(name), 'item.webp', 'copy.webp']]])
            self.write(base + 'mu-hd-' + digest(data) + '.bin', data)
            self.write(base + 'pack.json', encode(dict(id=name, muHD=[2, digest(data), len(data)],
                                                      textures={'armor': 'item.webp', 'other': 'copy.webp'})))

    def test_hd_install_selects_only_the_requested_stock_tier_and_retains_custom_content(self):
        self.hd_fixtures()
        before = snapshot(self.source)
        editions.pack(self.source, self.packs)
        editions.unpack(self.packs, self.target)
        self.assertEqual(snapshot(self.target), before)
        index = editions.read_index(self.packs)
        self.assertNotIn('hd-index', editions.selection(index, 'v097d'))
        with self.assertRaisesRegex(ValueError, 'Unavailable HD pack'):
            editions.selection(index, 'v097d', hd='512')
        for hd in ['512', '1024', 'original']:
            selected = editions.selection(index, 's6', ['Chi'], hd)
            self.assertIn('hd-index', selected)
            target = self.root / hd
            editions.unpack(self.packs, target, edition='s6', languages=['Chi'], hd=hd)
            output = snapshot(target)
            raw = output['packs/index.json']
            self.assertEqual(gzip.decompress(output['packs/index.json.gz']), raw)
            self.assertEqual(json.loads(raw)['other'], 12)
            names = {p['id'] for p in json.loads(raw)['packs']}
            self.assertEqual(names, {'custom'} if hd == 'original' else {'custom', 'upscaled-' + hd})
            self.assertIn('packs/custom/pack.json', output)
            for name, key in editions.HD.items():
                self.assertEqual(key in selected, name in names)
                for path in before:
                    if path.startswith('packs/' + name + '/'):
                        if name in names:
                            self.assertEqual(output[path], before[path])
                        else:
                            self.assertNotIn(path, output)

    def test_hd_only_selection_does_not_rewrite_page_and_needs_no_other_tier(self):
        self.hd_fixtures()
        editions.pack(self.source, self.packs)
        (self.packs / 'hd-1024.mu').unlink()
        args = [sys.executable, '-B', editions.__file__]
        report = json.loads(subprocess.check_output([*args, 'list', self.packs, '--hd', '512', '--sizes']))
        self.assertNotIn('hd-1024.mu', report['files'])
        subprocess.run([*args, 'unpack', self.packs, self.target, '--hd', '512'], check=True, capture_output=True)
        self.assertEqual((self.source / 'index.html').read_bytes(), (self.target / 'index.html').read_bytes())
        self.assertFalse((self.target / 'packs/upscaled-1024').exists())
        self.assertTrue((self.target / 'packs/upscaled-512/item.webp').is_file())

    def test_rejects_incomplete_stock_hd_payload(self):
        self.hd_fixtures()
        folder = self.source / 'packs/upscaled-512'
        next(folder.glob('mu-hd-*.bin')).write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'stale HD transfer'):
            editions.pack(self.source, self.packs)
        self.assertFalse(self.packs.exists())
        (folder / 'item.webp').unlink()
        with self.assertRaisesRegex(ValueError, 'Missing HD file'):
            editions.pack(self.source, self.packs)

    def test_full_is_exact_and_installing_only_the_requested_archives_works(self):
        self.write('packs-v097d/index.json', b'{"packs":[]}')
        before = snapshot(self.source)
        editions.pack(self.source, self.packs, model_replay=True)
        self.assertEqual(snapshot(self.source), before)
        editions.unpack(self.packs, self.target)
        self.assertEqual(snapshot(self.target), before)
        cmd = [sys.executable, '-B', editions.__file__]
        args = ['--edition', 's6', '--languages', 'Chi']
        names = subprocess.check_output([*cmd, 'list', self.packs, *args], text=True).splitlines()
        self.assertEqual(names, ['editions.json', 'common.mu', 's6.mu', 's6-index.mu', 's6-Chi.mu'])
        for archive in self.packs.iterdir():
            if archive.name not in names:
                archive.unlink()
        target = self.root / 'selected'
        subprocess.run([*cmd, 'unpack', self.packs, target, *args], capture_output=True, check=True)
        result = snapshot(target)
        self.assertNotIn('Data-v097d', result)
        self.assertNotIn('game-assets-v097d', result)
        self.assertNotIn('assets-index-v097d.json', result)
        self.assertNotIn('packs-v097d/index.json', result)
        self.assertNotIn('Data/Local/Fre', result)
        self.assertNotIn('updates-' + self.fr['updates'][0] + '.bin', result)
        self.assertIn(b'name="munew-editions" content="s6"', result['index.html'])
        self.assertIn(b'name="munew-languages-s6" content="Eng Chi"', result['index.html'])
        self.assertNotIn(b'munew-languages-v097d', result['index.html'])
        for name in ['Data/Local/Chi/a.txt', 'Data/Local/Chi/a.txt.gz', 'Data/Local/Eng/a.txt',
                     'Data/Local/Chi/custom.txt', 'Data/Local/Custom/keep.txt', self.icon_path, self.graph,
                     'custom/keep.txt', 'packs/index.json', 'munew-sprites/only.png', 'items/chair.png']:
            self.assertEqual(result[name], before[name])
        index = json.loads(result['assets-index.json'])
        stamp = index.pop('built')
        self.assertEqual(stamp, digest(encode(index))[:32])
        self.assertEqual(index['groups'], [self.en, self.icons, self.map, self.zh])
        self.assertEqual(index['modelList'], self.s6['modelList'])
        for group in index['groups']:
            self.assertIn('updates-' + group['updates'][0] + '.bin', result)
        self.assertEqual(snapshot(self.source), before)

    def test_legacy_edition_has_its_own_tables_plus_shared_icons(self):
        editions.pack(self.source, self.packs)
        for p in self.packs.glob('s6*.mu'):
            p.unlink()
        editions.unpack(self.packs, self.target, edition='v097d')
        result = snapshot(self.target)
        for name in ['Data', 'game-assets', 'packs', 'munew-sprites', self.graph, 'assets-index.json']:
            self.assertNotIn(name, result)
        for name in ['Data-v097d/Local/Eng/a.txt', 'game-assets-v097d/Player/player.glb',
                     self.icon_path, 'items/chair.png', 'updates-' + self.en_old['updates'][0] + '.bin']:
            self.assertIn(name, result)
        html = result['index.html']
        self.assertIn(b'name="munew-editions" content="v097d"', html)
        self.assertIn(b'name="munew-languages-v097d" content="Eng"', html)
        self.assertNotIn(b'munew-terrain-gzip', html)
        self.assertEqual(result['assets-index-v097d.json'], (self.source / 'assets-index-v097d.json').read_bytes())

    def test_language_only_change_leaves_unrelated_archives_byte_identical(self):
        editions.pack(self.source, self.packs)
        second = self.root / 'updated'
        (self.source / ('updates-' + self.fr['updates'][0] + '.bin')).unlink()
        self.s6['groups'][-1] = self.group('language:Fre', 'Data/Local/Fre', 'a.txt', b'bonjour!')
        self.catalog()
        editions.pack(self.source, second)
        changed = {p.name for p in self.packs.iterdir() if p.read_bytes() != (second / p.name).read_bytes()}
        self.assertEqual(changed, {'editions.json', 's6-Fre.mu', 's6-index.mu'})

    def test_filter_reads_each_original_once_even_with_gzip(self):
        self.hd_fixtures()
        watched = ['index.html', 'assets-index.json', 'packs/index.json']
        for name in watched[:2]:
            self.write(name + '.gz', gzip.compress((self.source / name).read_bytes(), mtime=0))
        editions.pack(self.source, self.packs)
        reads = []
        read = Path.read_bytes

        def track(path):
            if path.is_relative_to(self.target):
                reads.append(path.relative_to(self.target).as_posix())
            return read(path)

        with patch.object(Path, 'read_bytes', track):
            editions.unpack(self.packs, self.target, edition='s6', languages=['Eng'], hd='original')
        self.assertCountEqual(reads, watched)
        for name in watched:
            raw = (self.target / name).read_bytes()
            self.assertEqual(gzip.decompress((self.target / (name + '.gz')).read_bytes()), raw)

    def test_owner_only_routes_exact_catalog_names_and_language_components(self):
        packs = {'s6-Chi', 'v097d-Fre', 'hd-index', 'hd-512'}
        for key, suffix in editions.SUFFIX.items():
            for ext in ['', '.br', '.gz']:
                name = f'assets-index{suffix}.json{ext}'
                self.assertEqual(editions.owner(name, packs), key + '-index')
                self.assertEqual(editions.owner(name + '/file', packs), 'common')
            self.assertEqual(editions.owner(f'game-assets{suffix}/Object1/a.glb', packs), key)
        self.assertEqual(editions.owner('Data/Local/Chi/x/y', packs), 's6-Chi')
        self.assertEqual(editions.owner('Data/Local/Chin/x', packs), 's6')
        self.assertEqual(editions.owner('Data-v097d/Local/Chi/a.txt', packs), 'v097d')
        self.assertEqual(editions.owner('packs/upscaled-512/x', packs), 'hd-512')
        self.assertEqual(editions.owner('packs/upscaled-1024/x', packs), 's6')

    def test_english_only_regenerates_matching_sidecars_for_both_editions(self):
        for name in ['index.html', 'assets-index.json']:
            self.write(name + '.gz', gzip.compress((self.source / name).read_bytes(), mtime=0))
        editions.pack(self.source, self.packs)
        editions.unpack(self.packs, self.target, languages=['Eng'])
        result = snapshot(self.target)
        for name in ['index.html', 'assets-index.json']:
            self.assertEqual(gzip.decompress(result[name + '.gz']), result[name])
        self.assertIn(b'name="munew-editions" content="s6 v097d"', result['index.html'])
        self.assertIn(b'name="munew-languages-s6" content="Eng"', result['index.html'])
        self.assertNotIn('Data/Local/Chi', result)
        self.assertNotIn('Data/Local/Fre', result)

    def test_unavailable_language_damaged_archives_and_existing_target(self):
        editions.pack(self.source, self.packs)
        with self.assertRaisesRegex(ValueError, 'Unavailable language'):
            editions.unpack(self.packs, self.target, edition='v097d', languages=['Chi'])
        self.assertFalse(self.target.exists())
        bad = self.packs / 's6-Chi.mu'
        old = bad.read_bytes()
        bad.write_bytes(old[:-1] + bytes([old[-1] ^ 255]))
        with self.assertRaisesRegex(ValueError, 'Damaged archive'):
            editions.unpack(self.packs, self.target, edition='s6')
        self.assertFalse(self.target.exists())
        editions.unpack(self.packs, self.target, languages=['Fre'])
        before = snapshot(self.target)
        with self.assertRaises(FileExistsError):
            editions.unpack(self.packs, self.target)
        self.assertEqual(snapshot(self.target), before)

    def test_reject_stale_updates_misordered_languages_and_cross_edition_rows(self):
        self.write('Data/Local/Fre/a.txt', b'bonsoir')
        with self.assertRaisesRegex(ValueError, 'Stale update hashes'):
            editions.pack(self.source, self.packs)
        self.assertFalse(self.packs.exists())
        self.s6['groups'] = [self.en, self.zh, self.map]
        self.catalog()
        with self.assertRaisesRegex(ValueError, 'Language groups must follow'):
            editions.pack(self.source, self.packs)
        self.s6['groups'] = [self.en_old]
        self.catalog()
        with self.assertRaisesRegex(ValueError, 'Cross-package reference'):
            editions.pack(self.source, self.packs)
        self.assertFalse(self.packs.exists())

    def test_declines_dangling_or_unsafe_packages(self):
        editions.pack(self.source, self.packs)
        index = self.packs / 'editions.json'
        saved = json.loads(index.read_bytes())
        for key in ['../secret', 's6-../X', 'v097d-Eng', 'custom']:
            with self.subTest(key=key):
                saved['packs'][key] = saved['packs']['s6']
                index.write_bytes(encode(saved))
                with self.assertRaisesRegex(ValueError, 'Invalid package'):
                    editions.unpack(self.packs, self.target)
                del saved['packs'][key]
                self.assertFalse(self.target.exists())
        del saved['packs']['s6-Fre']
        index.write_bytes(encode(saved))
        with self.assertRaisesRegex(ValueError, 'Incomplete language'):
            editions.unpack(self.packs, self.target)
        self.assertFalse(self.target.exists())

    def test_validate_skipped_records_and_roll_back_wrong_restored_size(self):
        editions.pack(self.source, self.packs)
        path = self.packs / 'editions.json'
        saved = path.read_bytes()
        for field, value in [('bytes', True), ('sha256', 'A' * 64), ('unpacked', False),
                             ('unpacked', release.MAX_TREE)]:
            with self.subTest(field=field, value=value):
                index = json.loads(saved)
                index['packs']['s6-Fre'][field] = value
                path.write_bytes(encode(index))
                with self.assertRaises(ValueError):
                    editions.unpack(self.packs, self.target, edition='v097d')
                self.assertFalse(self.target.exists())
        index = json.loads(saved)
        index['packs']['s6-Fre']['unpacked'] += 1
        path.write_bytes(encode(index))
        with self.assertRaisesRegex(ValueError, 'restored size'):
            editions.unpack(self.packs, self.target)
        self.assertEqual(set(self.root.iterdir()), {self.source, self.packs})

    def test_stale_sidecar_cancels_filtered_restore(self):
        self.write('index.html.gz', gzip.compress(b'not this page', mtime=0))
        editions.pack(self.source, self.packs)
        with self.assertRaisesRegex(ValueError, 'Stale sidecar'):
            editions.unpack(self.packs, self.target, edition='v097d')
        self.assertFalse(self.target.exists())

    def test_symlinks_and_in_tree_destinations_are_rejected(self):
        with self.assertRaises(ValueError):
            editions.pack(self.source, self.source / 'dest')
        (self.source / 'link').symlink_to('assets')
        with self.assertRaises(ValueError):
            editions.pack(self.source, self.packs)
        self.assertFalse(self.packs.exists())

    def test_selection_sizes_count_even_the_index_and_shared_files_once(self):
        editions.pack(self.source, self.packs)
        cmd = [sys.executable, '-B', editions.__file__, 'list', self.packs, '--languages', 'Chi', '--sizes']
        report = json.loads(subprocess.check_output(cmd))
        self.assertEqual(report['fullBytes'], sum(p.stat().st_size for p in self.packs.iterdir()))
        self.assertEqual(report['selectedBytes'], sum((self.packs / k).stat().st_size for k in report['files']))
        self.assertEqual(report['savedBytes'], (self.packs / 's6-Fre.mu').stat().st_size)

    def test_two_editions_share_a_language_revision_table_without_sharing_folders(self):
        zh_old = self.group('language:Chi', 'Data-v097d/Local/Chi', 'a.txt', '中文'.encode(), compress=True)
        self.old['groups'].append(zh_old)
        self.catalog()
        editions.pack(self.source, self.packs)
        editions.unpack(self.packs, self.target, edition='v097d', languages=['Chi'])
        remnant = snapshot(self.target)
        self.assertIn('Data-v097d/Local/Chi/a.txt', remnant)
        self.assertIn('updates-' + zh_old['updates'][0] + '.bin', remnant)
        self.assertNotIn('Data/Local/Chi/a.txt', remnant)
        self.assertIn(b'name="munew-languages-v097d" content="Eng Chi"', remnant['index.html'])

"""Offline checks using a temporary Git checkout, with no downloads."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import prepare


class InstallTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        self.work = self.root / 'checkout'
        self.state = self.work / '.git/munew.json'
        self.work.mkdir()
        swap = patch.multiple(prepare, WORK=self.work, STATE=self.state)
        swap.start()
        self.addCleanup(swap.stop)
        prepare.git('init', '--quiet')
        self.target = self.work / 'main.ts'
        self.target.write_text('original')
        prepare.git('add', 'main.ts')
        prepare.git('-c', 'user.name=test', '-c', 'user.email=test@example.org',
                    'commit', '-qm', 'initial')
        self.source = self.root / 'update.ts'
        self.source.write_text('updated')
        self.files = {'main.ts': self.source}
        self.old = {'files': {'main.ts': prepare.digest(self.target)}}

    def test_gear_requires_assets_and_remembers_opt_in(self):
        with patch.object(prepare, 'pack_gear') as pack, patch.object(prepare, 'pack_art'), \
                patch.object(prepare, 'pack_rig'):
            prepare.install(self.files, self.old, False, shared_gear=True)
            prepare.install(self.files, json.loads(self.state.read_text()), True)
            pack.assert_not_called()
            prepare.install(self.files, json.loads(self.state.read_text()), True, shared_gear=True)
            pack.assert_called_once_with(self.work, isolated=True)
            prepare.install(self.files, json.loads(self.state.read_text()), True)
            self.assertEqual(pack.call_count, 2)

    def test_idempotent(self):
        prepare.install(self.files, self.old, False)
        saved = self.target.stat().st_mtime_ns
        prepare.install(self.files, self.old, False)
        self.assertEqual(self.target.read_text(), 'updated')
        self.assertEqual(self.target.stat().st_mtime_ns, saved)

    def test_dark_soul_maps_are_flat_and_installed_as_binary(self):
        source = self.root / 'client'
        folder = source / 'src/common/munew-dark-soul'
        (folder / 'drafts').mkdir(parents=True)
        payload = b'RIFF\x00\xff\r\nWEBP'
        (folder / 'upper.webp').write_bytes(payload)
        (folder / 'drafts/upper.webp').write_bytes(b'draft')
        (folder / 'upper.png').write_bytes(b'preview')
        (folder.parent / 'other.webp').write_bytes(b'other')
        (folder / 'link.webp').symlink_to(folder.parent / 'other.webp')
        (source / 'tools').mkdir()
        for name in ('trimDist.mjs', 'downloadCatalog.ts'):
            (source / 'tools' / name).touch()
        # Exercise the real overlay with a minimal upstream patch.
        (source / 'patches').mkdir()
        (source / 'patches/common.diff').write_bytes(
            b'--- a/src/main.ts\n+++ b/src/main.ts\n@@ -1 +1 @@\n-old\n+new\n')
        (self.work / 'src').mkdir()
        (self.work / 'src/main.ts').write_bytes(b'old\n')
        prepare.git('add', 'src/main.ts')
        prepare.git('-c', 'user.name=test', '-c', 'user.email=test@example.org',
                    'commit', '-qm', 'fixture')
        with patch.multiple(prepare, SOURCE=source, REV='HEAD', PATCH_GROUPS=('common',)):
            files = prepare.overlay(self.root / 'staged')
            name = 'src/common/munew-dark-soul/upper.webp'
            self.assertEqual({key for key in files if key.startswith('src/common/')}, {name})
            prepare.install(files, {}, False)
            self.assertEqual((self.work / name).read_bytes(), payload)
            self.assertIn(name, json.loads(self.state.read_text())['files'])

    def stage_gear(self):
        folder = prepare.SOURCE / prepare.DARK_SOUL
        files = {f'{prepare.DARK_SOUL}/{f.name}': f for f in folder.glob('*.webp')}
        return files, prepare.stage_equipment_pbr(files, self.root)

    @patch('prepare.pack_art')
    @patch('prepare.pack_rig')
    def test_equipment_manifest_preserves_other_keys_and_snapshot(self, *_):
        target = self.work / prepare.PBR_MANIFEST
        target.parent.mkdir(parents=True)
        other = {'upper_15m': {'normal': 'original.png'}}
        target.write_text(json.dumps(other))
        files, before = self.stage_gear()
        self.assertEqual(sum(f.startswith('Data/PBR/munew-dark-soul/') for f in files), 18)
        self.assertEqual(sum(f.startswith('Data/PBR/munew-dragon-flame/') for f in files), 14)
        self.assertEqual({f for f in files if f.startswith('public/')}, set(prepare.DRAGON_MODELS))
        self.assertEqual(sum(f.startswith('src/') for f in files), 12)
        self.assertEqual(sum(f.endswith('-flow.webp') for f in files), 6)
        prepare.install(files, self.old, True, manifest_base=before)
        manifest = json.loads(target.read_text())
        self.assertEqual(len(manifest), 12)
        for path, key in prepare.DRAGON_MODELS.items():
            self.assertEqual((self.work / path).read_bytes(), (prepare.DRAGON_FLAME / Path(path).name).read_bytes())
            self.assertEqual(manifest[key]['metallicRoughness'], f'munew-dragon-flame/{key}_mr35.png')
            self.assertEqual(manifest[key]['normal'], f'munew-dragon-flame/{key}_n.png')
        self.assertEqual(manifest['mudragon22glovev1']['emissive'], manifest['mudragon22pantv1']['emissive'])
        self.assertEqual(manifest['upper_15m'], other['upper_15m'])
        for key, entry in manifest.items():
            if key in other:
                continue
            self.assertEqual(set(entry), {'emissive', 'normal', 'metallicRoughness'})
            for value in entry.values():
                self.assertTrue((target.parent / value).is_file())
        prepare.guard.verify(self.work)
        files, before = self.stage_gear()
        saved = target.stat().st_mtime_ns
        prepare.install(files, json.loads(self.state.read_text()), True, manifest_base=before)
        self.assertEqual(saved, target.stat().st_mtime_ns)
        prepare.guard.verify(self.work)

    def test_dragon_flame_rejects_local_model_or_manifest_conflict(self):
        target = self.work / prepare.PBR_MANIFEST
        target.parent.mkdir(parents=True)
        target.write_text('{"mudragon22helmv1": {"normal": "mine.png"}}')
        with self.assertRaisesRegex(SystemExit, 'Conflicting PBR key mudragon22helmv1'):
            self.stage_gear()
        target.unlink()
        model = self.work / 'public/game-assets/Player/HelmMale22.glb'
        model.parent.mkdir(parents=True)
        model.write_bytes(b'local edit')
        files, before = self.stage_gear()
        with self.assertRaisesRegex(SystemExit, 'Local change'):
            prepare.install(files, self.old, True, manifest_base=before)
        self.assertEqual(model.read_bytes(), b'local edit')
        self.assertFalse(target.exists())
        self.assertFalse((target.parent / 'munew-dragon-flame').exists())

    def test_dark_soul_manifest_rejects_conflicts_and_concurrent_edits(self):
        target = self.work / prepare.PBR_MANIFEST
        target.parent.mkdir(parents=True)
        target.write_text('{"munew-dark-soul-armor.webp": {"normal": "mine.png"}}')
        with self.assertRaisesRegex(SystemExit, 'Conflicting PBR key'):
            self.stage_gear()
        target.unlink()
        files, before = self.stage_gear()
        target.write_text('{"other": {}}')
        with self.assertRaisesRegex(SystemExit, 'Local change'):
            prepare.install(files, self.old, True, manifest_base=before)
        self.assertEqual(target.read_text(), '{"other": {}}')
        self.assertFalse((target.parent / 'munew-dark-soul').exists())

    def test_unchanged_overlay_hashes_each_target_once(self):
        prepare.install(self.files, self.old, False)
        old = json.loads(self.state.read_text())
        with patch.object(prepare, 'digest', wraps=prepare.digest) as digest, \
                patch.object(prepare.shutil, 'copyfile') as copy:
            prepare.install(self.files, old, False)
        self.assertEqual([c.args[0] for c in digest.call_args_list].count(self.target), 1)
        copy.assert_not_called()

    def test_local_change_during_asset_scan_is_preserved(self):
        def scan(*args, **kwargs):
            self.target.write_text('editor saved')
            return {'rules': {'independent': [], 'ids': {}}, 'references': {}}, None, []
        with patch.object(prepare.guard, 'inspect', side_effect=scan), \
                patch.object(prepare, 'pack_art'), patch.object(prepare, 'pack_rig'), \
                patch.object(prepare.guard, 'save'):
            with self.assertRaisesRegex(SystemExit, 'Local change'):
                prepare.install(self.files, self.old, True)
        self.assertEqual(self.target.read_text(), 'editor saved')
        self.assertFalse(self.state.exists())

    def test_staged_content_with_restored_worktree(self):
        self.target.write_text('local')
        prepare.git('add', 'main.ts')
        self.target.write_text('original')
        with self.assertRaises(SystemExit):
            prepare.install(self.files, self.old, False)
        self.assertEqual(prepare.git('show', ':main.ts'), 'local')
        self.assertEqual(self.target.read_text(), 'original')

    def test_preflight_before_writes(self):
        self.files['other.ts'] = self.source
        (self.work / 'other.ts').write_text('local')
        with self.assertRaises(SystemExit):
            prepare.install(self.files, self.old, False)
        self.assertEqual(self.target.read_text(), 'original')
        self.assertFalse(self.state.exists())

    def test_redirected_parent(self):
        (self.work / 'src').symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(SystemExit):
            prepare.install({'src/out.ts': self.source}, self.old, False)
        self.assertFalse((self.root / 'out.ts').exists())


class CheckoutTests(unittest.TestCase):
    """Exercise sparse patterns against real Git trees and a local promisor remote."""

    runtime = [
        'Data/gate.bmd', 'Data/Interface/UI/Face.ozt', 'Data/Interface/Icon.OZJ',
        'Data/Local/Eng/event.bmd', 'Data/Local/Chi/Names.txt', 'Data/Local/Banner.OZT',
        'Data/PBR/sub/texture.ktx2', 'Data/Logo/logo.OZJ', 'Data/Effect/image.ozt',
        'Data/World1/mini_map.OZT', 'Data/World1/Minimap.bmd', 'Data/world55/leaf01.ozt',
        'Data/world56/leaf02.ozj', 'Data/object8/snotice02.OZJ', 'Data/Object1/notice.OZJ',
        'Data/Object7/snotice.OZJ', 'Data/Skill/gmmzine.OZJ', 'Data-v097d/Gate.bmd',
        'public/game-assets/World1/EncTerrain1.map', 'public/game-assets/Player/Angel.glb',
        'public/packs/pack.json', 'public/items/item.png',
        'Data/World1/TileGrass02.OZT',
    ] + [f'Data/Object8/wt{n:02d}.OZJ' for n in range(32)]
    raw = ['Data/Player/player.bmd', 'Data/World1/EncTerrain1.map',
           'Data/Interface/UI/Face.tga', 'Data/Object8/wt32.OZJ', 'Data/Monster/raw.bmd']
    source = ['public/sw.js', 'public/js/basisTranscoder/1/basis_transcoder.wasm', 'src/main.tsx']
    excluded = ['public/game-assets/Music/example.ogg', 'public/dev/example.mid']

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        origin = root / 'origin'
        origin.mkdir()
        with patch.object(prepare, 'WORK', origin):
            prepare.git('init', '--quiet')
            prepare.git('config', 'uploadpack.allowFilter', 'true')
            for name in self.source + self.runtime + self.raw + self.excluded:
                path = origin / name
                path.parent.mkdir(parents=True, exist_ok=True)
                if name.endswith('.glb'):
                    from tests.test_models import glb
                    path.write_bytes(glb(b'abcd'))
                else:
                    path.write_text(name)
            prepare.git('add', '.')
            prepare.git('-c', 'user.name=test', '-c', 'user.email=test@example.org',
                        'commit', '-qm', 'fixture')
            revision = prepare.git('rev-parse', 'HEAD')
            self.raw_hash = prepare.git('rev-parse', 'HEAD:' + self.raw[0])
        self.work = root / 'client'
        self.state = self.work / '.git/munew.json'
        template = root / 'grass.ts'
        template.write_text('test')
        swap = patch.multiple(prepare, WORK=self.work, STATE=self.state,
                              UPSTREAM=origin.as_uri(), REV=revision,
                              overlay=lambda _: {'src/libs/mu/localGrass.ts': template},
                              stage_equipment_pbr=lambda *_: None,
                              bake_grass=lambda _, src, out: out.write_bytes(src.read_bytes()),
                              pack_art=lambda _: None, pack_rig=lambda _: None)
        swap.start()
        self.addCleanup(swap.stop)

    def check_paths(self, runtime=False, full=False):
        for name in self.runtime + self.raw + self.source + self.excluded:
            present = name in self.source or runtime and name in self.runtime or full and name in self.raw
            self.assertEqual((self.work / name).is_file(), present, name)
        self.assertEqual(json.loads(self.state.read_text())['full_data'], full)

    def test_partial_checkout_does_not_fetch_conversion_blobs(self):
        prepare.prepare(False)
        self.check_paths(runtime=True)
        missing = prepare.git('rev-list', '--objects', '--missing=print', 'HEAD').splitlines()
        self.assertIn('?' + self.raw_hash, missing)

    def test_expand_in_place_without_shrinking_or_overwriting_edits(self):
        prepare.prepare(True)
        self.check_paths()
        prepare.prepare(False)
        self.check_paths(runtime=True)
        local = self.work / self.runtime[0]
        local.write_text('local change')
        prepare.prepare(False, full_data=True)
        prepare.prepare(False)
        prepare.prepare(True)
        self.check_paths(runtime=True, full=True)
        self.assertEqual(local.read_text(), 'local change')

    def test_old_sparse_profile_expands_once_for_grass_sources(self):
        with patch.object(prepare, 'SUPPLEMENTS', set()):
            prepare.prepare(False)
        item = self.work / 'Data/World1/TileGrass02.OZT'
        self.assertFalse(item.exists())
        settings = json.loads(self.state.read_text())
        del settings['grass_sources']
        self.state.write_text(json.dumps(settings))
        prepare.prepare(False)
        self.assertTrue(item.is_file())
        item.write_text('custom art')
        prepare.prepare(False)
        self.assertEqual(item.read_text(), 'custom art')

    def test_legacy_asset_checkout_remains_full(self):
        prepare.prepare(False, full_data=True)
        state = json.loads(self.state.read_text())
        del state['full_data']
        self.state.write_text(json.dumps(state))
        prepare.prepare(False)
        self.check_paths(runtime=True, full=True)


class PatchGroups(unittest.TestCase):
    def test_all_groups_are_processed_once(self):
        folder = prepare.SOURCE / 'patches'
        patches = [folder / f'{group}.diff' for group in prepare.PATCH_GROUPS]
        self.assertCountEqual(patches, folder.glob('*.diff'))
        with patch.object(prepare, 'WORK', prepare.ROOT):
            targets = set(prepare.patch_targets(patches))
        self.assertTrue(prepare.BUILD_FILES <= targets)
        self.assertIn('src/boot.tsx', targets)
        self.assertIn('src/libs/mu/getTerrainData.ts', targets)

    def test_invalid_or_ambiguous_target(self):
        for bad in ('src/../bad', 'src/a/../b', 'src//b', 'tools/bad', 'src/b.ts', 'src/B.ts'):
            with self.subTest(name=bad), patch.object(prepare, 'git', return_value=f'1\t1\tsrc/b.ts\n1\t1\t{bad}'):
                with self.assertRaises(SystemExit):
                    list(prepare.patch_targets([]))

    @patch.dict('os.environ', GIT_CONFIG_COUNT='1', GIT_CONFIG_KEY_0='core.autocrlf',
                GIT_CONFIG_VALUE_0='true')
    def test_read_pinned_blobs_not_checkout(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            work = root / 'work'
            source = root / 'client'
            staged = root / 'staged'
            (source / 'patches').mkdir(parents=True)
            staged.mkdir()
            (work / 'src').mkdir(parents=True)
            with patch.multiple(prepare, WORK=work, SOURCE=source, REV='HEAD', PATCH_GROUPS=('a', 'b')):
                prepare.git('init', '--quiet')
                for group in ('a', 'b'):
                    (work / 'src' / group).write_bytes(b'original\n')
                prepare.git('add', '.')
                prepare.git('-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'base')
                for group in ('a', 'b'):
                    target = work / 'src' / group
                    target.write_bytes(group.encode() + b'\n')
                    diff = prepare.git('diff', '--', 'src/' + group)
                    (source / 'patches' / (group + '.diff')).write_bytes((diff + '\n').encode())
                    target.write_bytes(b'local\n')
                files = prepare.overlay(staged)
                for group in ('a', 'b'):
                    self.assertEqual(files['src/' + group].read_bytes(), group.encode() + b'\n')
                    self.assertEqual((work / 'src' / group).read_bytes(), b'local\n')

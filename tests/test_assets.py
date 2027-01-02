"""Editing safety from source to production preflight, with a local S6 checkout."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import assets
import fork_texture
import grass
import prepare
from tests.test_isolated_textures import sprite, tile
from tests.test_model_codec import model
from tests.test_models import glb, noise


class Editing(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.client = Path(tmp.name) / 'runtime/client'
        self.public = self.client / 'public'
        self.settings = self.client / '.git/munew.json'
        self.state = self.client / assets.STATE
        self.state.parent.mkdir(parents=True)
        self.rules = Path(tmp.name) / 'asset-rules.json'
        self.config = dict(ids={}, references={}, independent=[])
        self.rules.write_text(json.dumps(self.config))
        for swap in (patch.object(assets, 'RULES', self.rules),
                     patch.multiple(prepare, WORK=self.client, STATE=self.settings, git=lambda *args: '')):
            swap.start()
            self.addCleanup(swap.stop)
        self.a, self.b = 'game-assets/Item/a.gltf', 'game-assets/Item/b.gltf'
        self.tex = 'game-assets/Item/iron.png'
        self.own = 'game-assets/Item/mine.png'

    def write(self, name, data):
        path = (self.public if name.startswith('game-assets/') else self.client) / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def install(self, overlay=None, **kwargs):
        old = json.loads(self.settings.read_bytes()) if self.settings.exists() else {}
        prepare.install(overlay or {}, old, True, **kwargs)
        return assets.verify(self.client)

    def shared(self):
        for name in (self.a, self.b):
            self.write(name, b'{"images":[{"uri":"iron.png"}]}')
        self.write(self.tex, b'iron')
        return self.install()

    def test_model_links_and_digest_use_one_open_even_after_install(self):
        path = self.write(self.a, b'{"images":[{"uri":"iron.png"}]}')
        self.write(self.tex, b'iron')
        self.write('src/deep/nested/play.ts', b"load('Item/iron%2Epng')")
        expected = self.install()
        self.assertEqual(expected['references'][self.tex], [self.a, 'src/deep/nested/play.ts'])
        self.assertEqual(expected['files'][self.a], hashlib.sha256(path.read_bytes()).hexdigest())
        reads, original = [], Path.open

        def count(p, *args, **kwargs):
            if p == path:
                reads.append(p)
            return original(p, *args, **kwargs)

        with patch.object(Path, 'open', count):
            self.assertEqual(assets.verify(self.client), expected)
        self.assertEqual(reads, [path])

    def test_model_replaced_during_preflight_cannot_publish_mixed_snapshot(self):
        path = self.write(self.a, b'{"images":[]}')
        previous = assets.asset_refs._document

        def change(src, binary):
            result = previous(src, binary)
            path.write_bytes(b'{"images":[{"uri":"changed.png"}]}')
            return result

        with patch.object(assets.asset_refs, '_document', change), self.assertRaisesRegex(ValueError, 'changed'):
            self.install()
        self.assertFalse(self.state.exists())
        self.assertIn(b'changed.png', path.read_bytes())

    def test_reject_nested_source_and_asset_directory_links(self):
        for name in ['src/deep/nested', 'public/game-assets/Item/deep']:
            link = self.client / name
            link.parent.mkdir(parents=True, exist_ok=True)
            link.symlink_to(self.rules.parent, target_is_directory=True)
            with self.assertRaisesRegex(ValueError, 'symlink'):
                assets.inspect(self.client)
            link.unlink()

    def test_texture_fork_and_stale_source_block_publication(self):
        state = self.shared()
        details = assets.impact(self.client, state, self.tex)
        self.assertTrue(details['deleteBlocked'])
        self.assertEqual(details['usedBy'], [self.a, self.b])
        before = self.state.read_bytes()
        self.write(self.tex, b'gold')
        with patch.object(prepare, 'pack_rig') as pack, self.assertRaisesRegex(ValueError, 'Shared change'):
            self.install()
        pack.assert_not_called()
        self.assertEqual(self.state.read_bytes(), before)
        fork_texture.fork(self.client, self.a, self.tex, self.own)
        with self.assertRaisesRegex(ValueError, self.b):
            self.install()
        self.write(self.tex, b'iron')
        with self.assertRaisesRegex(ValueError, 'Stale'):
            assets.verify(self.client)
        state, diff, problems = assets.inspect(self.client)
        self.assertEqual(diff, dict(added=[self.own], changed=[self.a], deleted=[]))
        self.assertEqual(problems, [])
        self.assertEqual(assets.impact(self.client, state, self.b)['dependsOn'], [self.tex])
        self.install()
        self.write(self.own, b'blue')
        self.install()
        self.assertEqual((self.public / self.tex).read_bytes(), b'iron')

    def test_override_is_single_path_single_build_and_cannot_bypass_deletion(self):
        self.shared()
        self.write(self.tex, b'gold')
        with self.assertRaisesRegex(ValueError, 'No shared change'):
            self.install(allow_shared_change=[self.own])
        self.install(allow_shared_change=[self.tex])
        self.write(self.tex, b'silver')
        with self.assertRaisesRegex(ValueError, 'Shared change'):
            self.install()
        (self.public / self.tex).unlink()
        with self.assertRaisesRegex(ValueError, 'Missing .*iron.png'):
            self.install(allow_shared_change=[self.tex])
        (self.public / self.a).unlink()
        (self.public / self.b).unlink()
        self.install()

    def test_script_guard_checks_incoming_overlay_before_mutating_files(self):
        name = 'game-assets/Skill/z.glb'
        target = self.write(name, glb(noise(0)))
        self.install()
        target.unlink()
        src = Path(self.rules.parent / 'script.ts')
        src.write_text("load('Skill/z.glb')")
        with self.assertRaisesRegex(ValueError, 'z.glb used by src/load.ts'):
            self.install({'src/load.ts': src})
        self.assertFalse((self.client / 'src/load.ts').exists())
        src.write_text("load('Skill/optional.glb')")
        self.install({'src/load.ts': src})

    def test_declarations_protect_dynamic_paths_and_aliases_do_not_link_equal_copies(self):
        first, second = 'game-assets/Effect/sun.glb', 'game-assets/Effect/lamp.glb'
        self.write(first, glb(noise(1)))
        other = self.write(second, glb(noise(1)))
        self.config.update(ids={'sun': first}, references={'magic': [first]})
        self.rules.write_text(json.dumps(self.config))
        state = self.install()
        impact = assets.impact(self.client, state, 'sun')
        self.assertEqual(impact['usedBy'], ['rule:magic'])
        self.assertEqual(list(impact['equalEmbeddedImages'].values()), [sorted([first, second])])
        self.assertFalse(assets.impact(self.client, state, second)['deleteBlocked'])
        other.unlink()
        self.install()
        (self.public / first).unlink()
        with self.assertRaisesRegex(ValueError, 'rule:magic'):
            self.install()

    def test_relative_buffer_missing_from_first_build_and_unsafe_paths(self):
        self.write(self.a, b'{"buffers":[{"uri":"mesh.bin"}]}')
        with self.assertRaisesRegex(ValueError, 'mesh.bin'):
            self.install()
        self.write('game-assets/Item/mesh.bin', b'raw')
        self.install()
        (self.public / self.tex).symlink_to(self.rules)
        with self.assertRaisesRegex(ValueError, 'symlink'):
            self.install()

    def test_failed_cache_job_keeps_previous_state_and_blocks_build_until_repaired(self):
        self.shared()
        before = self.state.read_bytes()
        with patch.object(prepare, 'pack_gear', side_effect=ValueError('broken')):
            with self.assertRaisesRegex(ValueError, 'broken'):
                self.install(shared_gear=True)
        self.assertEqual(self.state.read_bytes(), before)
        with self.assertRaisesRegex(ValueError, 'did not complete'):
            assets.verify(self.client)
        self.install()

    def test_independent_paths_override_all_caches_and_invalid_rules_are_caught(self):
        item = 'game-assets/Item/test.glb'
        icon = 'Data/Interface/icon.OZT'
        grass_path = 'game-assets/World1/TileGrass01.OZT'
        rock = 'game-assets/World1/TileRock01.OZJ'
        self.write(item, glb(noise(1)))
        self.write(icon, sprite())
        self.write(grass_path, sprite())
        self.write(rock, tile(1))
        self.install(shared_core=True, shared_terrain=True)
        self.config['independent'] = [item, icon, rock, grass_path]
        self.rules.write_text(json.dumps(self.config))
        with self.assertRaisesRegex(ValueError, 'Stale'):
            assets.verify(self.client)
        self.install()
        self.assertEqual(json.loads((self.public / 'munew-models/Item.json').read_bytes()), {})
        self.assertEqual(json.loads((self.public / 'munew-sprites/index.json').read_bytes()), {})
        world = json.loads((self.public / 'munew-terrain/World1.json').read_bytes())
        self.assertNotIn('grass', world)
        self.assertEqual(world['files'], {})
        self.assertEqual(grass.grass_table(self.public / 'game-assets', exclude={grass_path}), {})
        self.config['independent'] = ['../outside.glb']
        self.rules.write_text(json.dumps(self.config))
        with self.assertRaisesRegex(ValueError, 'Unknown asset'):
            self.install()

    def test_gear_payload_lifetime_is_per_slot_even_with_one_remaining(self):
        prefix = 'game-assets/Player/'
        helm = self.write(prefix + 'HelmClass01.glb', model(1, texture=True))
        armor = self.write(prefix + 'ArmorClass01.glb', model(2, texture=True))
        self.install(shared_gear=True)
        directory = self.public / 'munew-gear'
        entries = lambda: json.loads((directory / 'Class.json').read_bytes())
        entry = entries()['01/Armor']
        pack = directory / (entry[0] + '.bin')
        before = (pack.read_bytes(), pack.stat().st_mtime_ns)
        helm.write_bytes(model(3))
        self.install()
        self.assertEqual(entries()['01/Armor'], entry)
        helm.unlink()
        self.install()
        self.assertEqual(entries(), {'01/Armor': entry})
        self.assertEqual((pack.read_bytes(), pack.stat().st_mtime_ns), before)
        self.config['independent'] = [prefix + armor.name]
        self.rules.write_text(json.dumps(self.config))
        self.install()
        self.assertEqual(entries(), {})
        self.assertFalse(pack.exists())
        self.assertEqual(armor.read_bytes(), model(2, texture=True))

    def test_build_command_works_from_checkout_and_fails_for_unprepared_edits(self):
        self.shared()
        cmd = [sys.executable, '-B', assets.__file__, 'verify', '--client', '.']
        subprocess.run(cmd, cwd=self.client, capture_output=True, check=True)
        self.write(self.own, b'unprepared')
        result = subprocess.run(cmd, cwd=self.client, capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b'prepare.py', result.stderr)

    def test_hd_pack_explicit_aliases_are_real_dependencies(self):
        base = 'packs/upscaled-512/'
        manifest = self.public / base / 'pack.json'
        manifest.parent.mkdir(parents=True)
        (manifest.parent.parent / 'index.json').write_text('{"packs":[{"id":"upscaled-512"}]}')
        manifest.write_text(json.dumps(dict(textures={'sword': 'a.webp', 'staff': 'a.webp'})))
        image = manifest.parent / 'a.webp'
        image.write_bytes(b'example')
        state = self.install()
        name = base + image.name
        self.assertEqual(assets.impact(self.client, state, base + 'pack.json')['dependsOn'], [name])
        self.assertEqual(len(assets.impact(self.client, state, name)['usedBy']), 2)
        image.write_bytes(b'edit')
        with self.assertRaisesRegex(ValueError, 'Shared change'):
            self.install()
        image.unlink()
        with self.assertRaisesRegex(ValueError, 'Missing .*a.webp'):
            self.install()

        manifest.unlink()
        with self.assertRaisesRegex(ValueError, 'Missing .*pack.json'):
            self.install()

    def test_linked_sources_and_a_missing_baseline_cannot_silently_bypass_protection(self):
        self.shared()
        (self.public / self.own).hardlink_to(self.public / self.tex)
        with self.assertRaisesRegex(ValueError, 'Hard-linked'):
            self.install()
        (self.public / self.own).unlink()
        self.state.unlink()
        with self.assertRaisesRegex(ValueError, 'Missing asset snapshot'):
            self.install()

    def test_player_and_root_relative_image_references_are_protected(self):
        self.write('src/player.ts', b"load('player.glb')")
        actor = self.write(assets.PLAYER, glb(noise(1)))
        self.write(self.a, b'{"images":[{"uri":"/game-assets/Item/iron.png"}]}')
        image = self.write(self.tex, b'iron')
        self.install()
        actor.unlink()
        image.unlink()
        with self.assertRaises(ValueError) as raised:
            self.install()
        self.assertIn(assets.PLAYER, str(raised.exception))
        self.assertIn(self.tex, str(raised.exception))

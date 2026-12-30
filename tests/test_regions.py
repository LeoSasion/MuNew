"""Check independent deployment archives using generated assets only."""
import base64
import gzip
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import regions
import release


def snapshot(root):
    return {p.relative_to(root).as_posix(): p.read_bytes() if p.is_file() else None
            for p in root.rglob('*')}


class RegionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.source = self.root / 'dist'
        self.packs = self.root / 'packs'
        self.target = self.root / 'restored'
        self.write('index.html', b'app')
        for suffix in ['', '-v097d']:
            for world in ['1', '11']:
                raw = (world + suffix).encode() * 2000
                model = f'game-assets{suffix}/Object{world}/model.glb'
                self.write(model, raw)
                self.write(model + '.gz', gzip.compress(raw, mtime=0))
                self.write(f'game-assets{suffix}/World{world}/Tile.OZJ', raw)
                self.write(f'Data{suffix}/World{world}/mini_map.OZT', raw)
        self.write('game-assets/WorldX/extra', b'custom')
        self.write('other/World1/f', b'custom')
        self.write('Data/其他', b'')
        (self.source / 'game-assets/World2/sub/empty').mkdir(parents=True)

    def write(self, name, data):
        path = self.source / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def test_full_roundtrip_and_standalone_archive_paths(self):
        before = snapshot(self.source)
        regions.pack(self.source, self.packs)
        self.assertEqual(set(p.name for p in self.packs.iterdir()),
                         {'regions.json', 'core.mu', 'World1.mu', 'World11.mu', 'World2.mu'})
        regions.unpack(self.packs, self.target)
        self.assertEqual(before, snapshot(self.target))
        self.assertEqual(before, snapshot(self.source))
        single = self.root / 'single'
        release.unpack(self.packs / 'World2.mu', single)
        self.assertTrue((single / 'game-assets/World2/sub/empty').is_dir())

    def test_only_selected_world_and_core_are_needed(self):
        regions.pack(self.source, self.packs)
        (self.packs / 'World11.mu').unlink()
        regions.unpack(self.packs, self.target, ['World1', 'World1'])
        out = snapshot(self.target)
        self.assertIn('game-assets-v097d/Object1/model.glb.gz', out)
        self.assertIn('game-assets/World1/Tile.OZJ', out)
        self.assertIn('Data-v097d/World1/mini_map.OZT', out)
        self.assertNotIn('game-assets/World2', out)
        self.assertNotIn('game-assets/Object11', out)
        self.assertNotIn('Data/World11', out)
        (self.packs / 'World1.mu').unlink()
        core = self.root / 'core'
        regions.unpack(self.packs, core, core_only=True)
        self.assertIn('index.html', snapshot(core))
        self.assertIn('other/World1/f', snapshot(core))
        self.assertIn('game-assets/WorldX/extra', snapshot(core))
        self.assertNotIn('game-assets/World1', snapshot(core))
        with self.assertRaises((OSError, ValueError)):
            regions.unpack(self.packs, self.root / 'missing')
        self.assertFalse((self.root / 'missing').exists())

    def test_private_model_terrain_and_map_cache_follow_their_world(self):
        a, b, c, d, shared = [x * 32 for x in 'abcde']
        for group, body, tile in [('1', a, c), ('11', b, d)]:
            body_ref = [body, 0, 256] if group == '1' else body
            model = {'tree.glb': ['sha', body_ref, 123, [[48, 32, shared]]]}
            if group == '1':
                raw = json.dumps(model).encode()
                model = {'size': len(raw), 'gzip': base64.b64encode(gzip.compress(raw)).decode()}
            self.write(f'munew-models/Object{group}.json', json.dumps(model).encode())
            self.write(f'munew-models/{body}.bin', b'body')
            terrain = {'files': {'Tile': [tile, 20], 'Common': [shared, 20]}}
            self.write(f'munew-terrain/World{group}.json', json.dumps(terrain).encode())
            self.write(f'munew-terrain/{tile}.bin', b'tile')
        self.write(f'munew-models/{shared}.img', b'shared')
        self.write(f'munew-terrain/{shared}.bin', b'shared')
        self.write(f'munew-terrain/{d}.bin.gz', b'sidecar')
        chrome, minimap = 'd' * 24 + '.png', 'f' * 24 + '.webp'
        sprites = {'interface/hud.ozt': chrome, 'world1/mini_map.ozt': chrome,
                   'world11/mini_map.ozt': minimap}
        self.write('munew-sprites/index.json', json.dumps(sprites).encode())
        self.write('munew-sprites/' + chrome, b'common')
        self.write('munew-sprites/' + minimap, b'private')
        regions.pack(self.source, self.packs)
        regions.unpack(self.packs, self.target, ['World1'])
        selected = snapshot(self.target)
        self.assertIn('munew-models/Object1.json', selected)
        self.assertIn(f'munew-models/{a}.bin', selected)
        self.assertIn(f'munew-terrain/{c}.bin', selected)
        self.assertNotIn(f'munew-models/{b}.bin', selected)
        self.assertNotIn(f'munew-terrain/{d}.bin.gz', selected)
        self.assertNotIn('munew-sprites/' + minimap, selected)
        core = self.root / 'core'
        regions.unpack(self.packs, core, core_only=True)
        common = snapshot(core)
        self.assertIn('munew-sprites/' + chrome, common)
        self.assertIn(f'munew-models/{shared}.img', common)
        self.assertIn(f'munew-terrain/{shared}.bin', common)
        self.assertNotIn(f'munew-models/{a}.bin', common)
        full = self.root / 'all'
        regions.unpack(self.packs, full)
        self.assertEqual(snapshot(full), snapshot(self.source))

    def test_atlas_shared_between_maps_does_not_move_private_chunks_into_core(self):
        shared, private = 'a' * 32, 'b' * 32
        for world in [1, 11]:
            body = str(world).zfill(32)
            parts = [[28, 8, shared, 4, 12], [36, 4, shared, 0, 12]]
            if world == 1:
                parts.extend([[42, 4, private, 0, 12], [46, 8, private, 4, 12]])
            entry = ['sha', [body, 120, 'pred'], 123, parts]
            self.write(f'munew-models/Object{world}.json', json.dumps({'x.glb': entry}).encode())
            self.write(f'munew-models/{body}.bin', b'body')
        for key in (shared, private):
            self.write(f'munew-models/{key}.img', bytes(12))
        groups = {name: files for name, files, _ in regions.partition(self.source)}
        self.assertIn(f'munew-models/{shared}.img', groups['core'])
        self.assertIn(f'munew-models/{private}.img', groups['World1'])
        self.assertIn('munew-models/Object11.json', groups['World11'])
        self.assertNotIn('munew-models/Object1.json', groups['core'])

    def test_prop_and_character_shared_files_belong_to_core(self):
        body, image = 'a' * 32, 'b' * 32
        data = json.dumps({'m.glb': ['', [body, 88], 123, [[32, 16, image]]]}).encode()
        for folder in ('Object1', 'Monster', 'NPC'):
            self.write(f'munew-models/{folder}.json', data)
        self.write(f'munew-models/{body}.bin', b'body')
        self.write(f'munew-models/{image}.img', b'image')
        regions.pack(self.source, self.packs)
        regions.unpack(self.packs, self.target, core_only=True)
        common = snapshot(self.target)
        self.assertNotIn('munew-models/Object1.json', common)
        for name in ('Monster.json', 'NPC.json', body + '.bin', image + '.img'):
            self.assertIn('munew-models/' + name, common)

    def test_unknown_cache_schema_keeps_whole_family_in_core(self):
        key = 'a' * 32
        self.write('munew-models/Object1.json', json.dumps({'m': ['', key, 123, []]}).encode())
        self.write('munew-models/Object2.json', b'{"size":3,"gzip":"AA=="}')
        self.write(f'munew-models/{key}.bin', b'body')
        regions.pack(self.source, self.packs)
        regions.unpack(self.packs, self.target, core_only=True)
        self.assertIn(f'munew-models/{key}.bin', snapshot(self.target))

    def test_corrupt_packages_and_index_roll_back(self):
        regions.pack(self.source, self.packs)
        index = self.packs / 'regions.json'
        saved = index.read_bytes()
        for field, value in [('id', '../escape'), ('id', 'core'), ('bytes', -1),
                             ('unpacked', release.MAX_TREE), ('unpacked', 1), ('sha256', 'x')]:
            with self.subTest(field=field, value=value):
                data = json.loads(saved)
                data['packs'][1][field] = value
                index.write_text(json.dumps(data))
                with self.assertRaises(ValueError):
                    regions.unpack(self.packs, self.target)
                self.assertFalse(self.target.exists())
        index.write_bytes(saved)
        archive = self.packs / 'World11.mu'
        raw = archive.read_bytes()
        archive.write_bytes(raw[:-1] + bytes([raw[-1] ^ 1]))
        with self.assertRaisesRegex(ValueError, 'Damaged archive'):
            regions.unpack(self.packs, self.target)
        self.assertFalse(self.target.exists())

    def test_no_overwrites_links_nested_outputs_or_invalid_selections(self):
        with self.assertRaises(ValueError):
            regions.pack(self.source, self.source / 'sub')
        link = self.source / 'link'
        link.symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(ValueError):
            regions.pack(self.source, self.packs)
        self.assertFalse(self.packs.exists())
        link.unlink()
        regions.pack(self.source, self.packs)
        with self.assertRaises(FileExistsError):
            regions.pack(self.source, self.packs)
        with self.assertRaises(ValueError):
            regions.unpack(self.packs, self.packs / 'output')
        for worlds in (['World999'], ['../outside'], ['core']):
            with self.assertRaises(ValueError):
                regions.unpack(self.packs, self.target, worlds)
            self.assertFalse(self.target.exists())
        archive = self.packs / 'World1.mu'
        saved = self.root / 'saved'
        archive.rename(saved)
        archive.symlink_to(saved)
        with self.assertRaises(ValueError):
            regions.unpack(self.packs, self.target)
        self.assertFalse(self.target.exists())
        self.target.mkdir()
        (self.target / 'marker').write_bytes(b'keep')
        with self.assertRaises(FileExistsError):
            regions.unpack(self.packs, self.target)
        self.assertEqual((self.target / 'marker').read_bytes(), b'keep')

    def test_failed_pack_and_duplicate_paths_leave_no_output(self):
        with patch.object(release, 'pack', side_effect=OSError('no space')):
            with self.assertRaises(OSError):
                regions.pack(self.source, self.packs)
        self.assertFalse(self.packs.exists())
        regions.pack(self.source, self.packs)
        index = self.packs / 'regions.json'
        data = json.loads(index.read_bytes())
        data['packs'].append({**data['packs'][0], 'id': 'World3'})
        (self.packs / 'World3.mu').write_bytes((self.packs / 'core.mu').read_bytes())
        index.write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, 'multiple groups'):
            regions.unpack(self.packs, self.target)
        self.assertFalse(self.target.exists())

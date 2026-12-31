"""Local cache checks using synthetic OZJ-like byte streams only."""
import gzip
from io import BytesIO
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import prepare
import terrain


class TerrainTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / '.git').mkdir()
        self.src = self.root / 'public/game-assets'
        self.dest = self.root / 'public/munew-terrain'
        self.a = self.src / 'World1'
        self.b = self.src / 'World2'
        for world in (self.a, self.b):
            world.mkdir(parents=True)
            (world / 'TileGrass01.OZJ').write_bytes(bytes(24) + b'\xff\xd8' + b'abc' * 15000)
            (world / 'TerrainLight.OZJ').write_bytes(bytes(24) + b'\xff\xd8' + world.name.encode() * 5000)

    def index(self, world):
        return json.loads((self.dest / (world.name + '.json')).read_bytes())

    def test_terrain_and_local_bake_agree_on_restored_grass(self):
        from tests.test_grass import card
        from grass import grass_ramp
        raw = self.root / 'Data/World1/TileGrass02.OZT'
        raw.parent.mkdir(parents=True)
        raw.write_bytes(card([[(1, 2, 3, 255)]]))
        terrain.pack_terrain(self.root)
        self.assertTrue(grass_ramp(self.a))
        self.assertEqual(self.index(self.a)['grass'][0], grass_ramp(self.a))
        terrain.pack_terrain(self.root, exclude={'Data/World1/TileGrass02.OZT'})
        self.assertNotIn('grass', self.index(self.a))

    def test_usage_preserves_sizes_duplicate_names_and_mixed_resolutions(self):
        usage = dict(slots=['A', 'A', 'B', 'C', 'D'], cells=[2] * 16)
        sizes = dict(A=128, B=256, C=256, D=128)
        self.assertEqual(terrain.layer_plan(usage, sizes), [usage['cells'], {'C': 'B', 'D': 'A'}])
        self.assertIsNone(terrain.layer_plan(usage, {'A': 128}))
        for cells in ([1] * 15, [0] * 16, [32] * 16, [None] * 16):
            self.assertIsNone(terrain.layer_plan(dict(usage, cells=cells), sizes))

    @unittest.skipUnless(terrain.Image, 'Requires Pillow')
    def test_filter_before_packing_and_retain_originals(self):
        names = ['TileRock01.OZJ', 'TileRock02.OZJ', 'TileRock03.OZJ']
        for i, name in enumerate(names):
            data = BytesIO()
            terrain.Image.new('RGB', (256, 256), (i, 34, 55)).save(data, 'JPEG')
            (self.a / name).write_bytes(bytes(24) + data.getvalue())
        originals = [(self.a / name).read_bytes() for name in names]
        usage = {'World1': dict(slots=names, cells=[1] * 15 + [4])}
        with patch.object(terrain, 'terrain_usage', return_value=usage):
            terrain.pack_terrain(self.root)
            index = self.index(self.a)
            self.assertEqual(index['layers'][1], {names[1]: names[2]})
            self.assertNotIn(names[1], index['files'])
            self.assertIn(names[0], index['files'])
            self.assertIn(names[2], index['files'])
            self.assertEqual(originals, [(self.a / name).read_bytes() for name in names])
            (self.a / names[0]).write_bytes(b'bad')
            terrain.pack_terrain(self.root)
            self.assertNotIn('layers', self.index(self.a))
            self.assertIn(names[1], self.index(self.a)['files'])

    def test_missing_scanner_does_not_require_node_or_skip_files(self):
        (self.root / 'src/maps').mkdir(parents=True)
        (self.root / 'src/maps/layers.ts').touch()
        with patch.object(terrain.subprocess, 'run', side_effect=FileNotFoundError):
            terrain.pack_terrain(self.root)
        self.assertNotIn('layers', self.index(self.a))
        self.assertIn('TileGrass01.OZJ', self.index(self.a)['files'])

    def test_deduplication_and_exact_split_reassembly(self):
        (self.a / 'TileRock01.OZJ').write_bytes(bytes(24) + b'\xff\xd8' + b'x' * 3000)
        (self.a / 'TileRock02.OZJ').write_bytes(bytes(24) + b'\xff\xd8' + b'y' * 23000)
        (self.a / 'TileWater01.OZJ').write_bytes(b'not an image')
        (self.a / 'TileGround01.OZJ').symlink_to(self.a / 'TileRock01.OZJ')
        (self.src / 'World3').symlink_to(self.b, target_is_directory=True)
        terrain.pack_terrain(self.root)
        self.assertFalse((self.dest / 'World3.json').exists())
        self.assertEqual(len(list(self.dest.glob('*.bin'))), 3)
        left, right = self.index(self.a)['files'], self.index(self.b)['files']
        self.assertEqual(len(left), 4)
        self.assertEqual(left['TileGrass01.OZJ'], right['TileGrass01.OZJ'])
        self.assertNotEqual(left['TerrainLight.OZJ'][0], right['TerrainLight.OZJ'][0])
        for name, (key, size, sha, length, head, tail, worlds) in left.items():
            self.assertEqual(worlds, 2 if name == 'TileGrass01.OZJ' else 1)
            data = gzip.decompress((self.dest / (key + '.bin')).read_bytes())
            self.assertEqual(len(data), size)
            first = min(terrain.PREFIX, length)
            raw = data[head:head+first] + data[tail:tail+length-first]
            self.assertEqual(terrain.digest(raw), sha)
            self.assertEqual(raw, (self.a / name).read_bytes())

    def test_retire_only_owned_files_and_avoid_redirects(self):
        terrain.pack_terrain(self.root)
        old = self.index(self.a)['files']['TerrainLight.OZJ'][0]
        stale = self.dest / (old + '.bin')
        stale.write_bytes(b'local edit')
        (self.a / 'TerrainLight.OZJ').unlink()
        (self.b / 'TerrainLight.OZJ').unlink()
        terrain.pack_terrain(self.root)
        self.assertEqual(stale.read_bytes(), b'local edit')
        self.assertEqual(len(list(self.dest.glob('*.bin'))), 2)
        idx = self.dest / 'World1.json'
        idx.unlink()
        idx.symlink_to(stale)
        with self.assertRaises(ValueError):
            terrain.pack_terrain(self.root)
        self.assertEqual(stale.read_bytes(), b'local edit')

    def test_splits_before_the_size_limit(self):
        (self.a / 'TileRock02.OZJ').write_bytes(bytes(24) + b'\xff\xd8' + b'y' * 23000)
        with patch.object(terrain, 'PACK_LIMIT', 48000):
            terrain.pack_terrain(self.root)
        files = self.index(self.a)['files']
        self.assertNotEqual(files['TerrainLight.OZJ'][0], files['TileRock02.OZJ'][0])
        self.assertTrue(all(tile[1] <= 48000 for tile in files.values()))

    def test_opt_in_independent_of_model_cache(self):
        state = self.root / '.git/state'
        with patch.multiple(prepare, WORK=self.root, STATE=state), patch.object(prepare, 'git', return_value=''), \
                patch.object(prepare, 'pack_terrain') as build, patch.object(prepare, 'pack_models') as models:
            prepare.install({}, {}, True)
            build.assert_not_called()
            prepare.install({}, {}, True, shared_terrain=True)
            build.assert_called_once_with(self.root, isolated=True)
            models.assert_not_called()
            prepare.install({}, json.loads(state.read_text()), True, shared_models=True)
            self.assertEqual(build.call_count, 2)
            models.assert_called_once_with(self.root, isolated=True)

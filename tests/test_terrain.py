"""Local cache checks using synthetic OZJ-like byte streams only."""
import gzip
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
            build.assert_called_once_with(self.root)
            models.assert_not_called()
            prepare.install({}, json.loads(state.read_text()), True, shared_models=True)
            self.assertEqual(build.call_count, 2)
            models.assert_called_once_with(self.root)

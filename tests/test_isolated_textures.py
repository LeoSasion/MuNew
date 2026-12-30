"""Texture editing and fallback checks with synthetic OZJ/OZT files."""
import gzip
from io import BytesIO
import json
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

import art
import terrain


def tile(value):
    return bytes(24) + b'\xff\xd8' + bytes([value]) * 24000


def sprite():
    header = bytearray(22)
    header[6] = 2
    struct.pack_into('<HHBB', header, 16, 16, 16, 32, 32)
    return bytes(header) + bytes([3, 2, 1, 255]) * 256


class TextureTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.client = Path(temp.name)
        (self.client / '.git').mkdir()
        self.maps = self.client / 'public/game-assets'
        self.cache = self.client / 'public/munew-terrain'
        self.sprites = self.client / 'public/munew-sprites'
        self.ui = self.client / 'Data/Interface'
        self.ui.mkdir(parents=True)
        for world in ('World1', 'World2'):
            (self.maps / world).mkdir(parents=True)

    def catalog(self, world='World2'):
        return json.loads((self.cache / (world + '.json')).read_bytes())

    def test_single_tile_transport_and_last_owner_removal(self):
        world = self.maps / 'World2'
        first, second = world / 'TileGrass01.OZJ', world / 'TileWater01.OZJ'
        first.write_bytes(tile(1))
        second.write_bytes(tile(2))
        terrain.pack_terrain(self.client, isolated=True)
        original = self.catalog()['files']
        self.assertNotEqual(original[first.name][0], original[second.name][0])
        key, size, sha, length, head, tail, _ = original[second.name]
        payload = self.cache / (key + '.bin')
        packed = payload.read_bytes()
        self.assertEqual(gzip.decompress(packed), tile(2))
        self.assertEqual((size, sha, length, head, tail),
                         (len(tile(2)), terrain.digest(tile(2)), len(tile(2)), 0, terrain.PREFIX))
        # A duplicate in an earlier map must not reorder this manifest.
        manifest = (self.cache / 'World2.json').read_bytes()
        duplicate = self.maps / 'World1/TerrainLight.OZJ'
        for value in (2, 3, 2, None):
            if value is None:
                duplicate.unlink()
            else:
                duplicate.write_bytes(tile(value))
            terrain.pack_terrain(self.client, isolated=True)
            if value == 2:
                self.assertEqual(self.catalog('World1')['files'][duplicate.name], original[second.name])
                self.assertEqual(len(list(self.cache.glob('*.bin'))), 2)
            self.assertEqual((self.cache / 'World2.json').read_bytes(), manifest)
        for value in (2, 4, None):
            if value is None:
                first.unlink()
            else:
                first.write_bytes(tile(value))
            terrain.pack_terrain(self.client, isolated=True)
            self.assertEqual(self.catalog()['files'][second.name], original[second.name])
            self.assertEqual(payload.read_bytes(), packed)
        second.unlink()
        terrain.pack_terrain(self.client, isolated=True)
        self.assertFalse(payload.exists())

    @unittest.skipUnless(terrain.Image, 'Pillow optional')
    def test_unused_slots_stay_independent_and_exclusions_cannot_be_aliased(self):
        names = ['TileRock01.OZJ', 'TileRock02.OZJ']
        for i, name in enumerate(names):
            image = BytesIO()
            terrain.Image.new('RGB', (256, 256), (i * 90, 0, 20)).save(image, 'JPEG')
            (self.maps / 'World2' / name).write_bytes(bytes(24) + image.getvalue())
        cells = [1] * 16
        usage = {'World2': dict(slots=names, cells=cells)}
        with patch.object(terrain, 'terrain_usage', return_value=usage):
            terrain.pack_terrain(self.client, isolated=True)
            self.assertEqual(self.catalog()['layers'], [cells, {}])
            self.assertEqual(set(self.catalog()['files']), set(names))
            for isolated in (False, True):
                for name in names:
                    terrain.pack_terrain(self.client, isolated=isolated,
                                         exclude={'game-assets/World2/' + name})
                    self.assertNotIn('layers', self.catalog())
                    self.assertEqual(set(self.catalog()['files']), set(names) - {name})
            terrain.pack_terrain(self.client, exclude={'game-assets/World2/EncTerrain2.map'})
            self.assertNotIn('layers', self.catalog())
            self.assertEqual(set(self.catalog()['files']), set(names))

    def test_world_specific_exclusions(self):
        for world in ('World1', 'World2'):
            (self.maps / world / 'TileGrass01.OZT').write_bytes(sprite())
            (self.maps / world / 'TileGrass01.OZJ').write_bytes(tile(1))
        terrain.pack_terrain(self.client, isolated=True,
                             exclude={'game-assets/World2/TileGrass01.OZT',
                                      'game-assets/World1/TileGrass01.OZJ'})
        self.assertNotIn('grass', self.catalog())
        self.assertIn('TileGrass01.OZJ', self.catalog()['files'])
        self.assertIn('grass', self.catalog('World1'))
        self.assertEqual(self.catalog('World1')['files'], {})

    def test_sprite_exclusion_is_path_specific(self):
        first, second = self.ui / 'A.OZT', self.ui / 'B.OZT'
        for path in (first, second):
            path.write_bytes(sprite())
        art.pack_art(self.client)
        index = self.sprites / 'index.json'
        image = json.loads(index.read_bytes())['interface/b.ozt']
        art.pack_art(self.client, exclude={'Data/Interface/A.OZT', 'Data/Interface/b.ozt'})
        self.assertEqual(json.loads(index.read_bytes()), {'interface/b.ozt': image})
        self.assertTrue(art.generated(self.sprites, image))
        self.assertEqual(first.read_bytes(), sprite())

    def test_sprite_conflicts_fail_before_writes_even_when_excluded(self):
        (self.ui / 'A.OZT').write_bytes(sprite())
        for a, b in [('B.OZT', 'b.ozt'), ('Caf\u00e9.OZT', 'Cafe\u0301.OZT')]:
            with self.subTest(a=a):
                (self.ui / a).write_bytes(sprite())
                (self.ui / b).write_bytes(b'invalid')
                with self.assertRaisesRegex(ValueError, 'collision'):
                    art.pack_art(self.client, exclude={'Data/Interface/' + b})
                self.assertFalse(self.sprites.exists())
                (self.ui / a).unlink()
                (self.ui / b).unlink()

    def test_sprite_input_links_are_refused(self):
        source = self.ui / 'A.OZT'
        source.write_bytes(sprite())
        for target, link in [(source, self.ui / 'B.OZT'), (self.ui, self.ui / 'nested'),
                             (self.ui, self.client / 'Data/World1')]:
            with self.subTest(link=link):
                link.symlink_to(target, target_is_directory=target.is_dir())
                with self.assertRaisesRegex(ValueError, 'symlink'):
                    art.pack_art(self.client)
                self.assertFalse(self.sprites.exists())
                link.unlink()

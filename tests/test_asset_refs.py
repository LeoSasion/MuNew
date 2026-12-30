"""Static dependencies for model and texture changes. No real assets needed."""
import base64
import hashlib
import json
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

import asset_refs
from tests.test_models import glb


def binary(doc, extra=b''):
    header = json.dumps(doc).encode()
    header += b' ' * (-len(header) % 4)
    return struct.pack('<4sIII4s', b'glTF', 2, 20 + len(header) + len(extra),
                       len(header), b'JSON') + header + extra


class AssetReferences(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.paths = set()

    def write(self, name, data):
        base = self.root / 'public' if name.startswith('game-assets/') else self.root
        path = base / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data.encode() if isinstance(data, str) else data)
        if not name.startswith('src/'):
            self.paths.add(name)
        return path

    def test_external_targets_even_if_missing_and_owners_are_deduplicated(self):
        a, b = 'game-assets/Item/Event/a.glb', 'game-assets/Item/b.gltf'
        doc = dict(images=[dict(uri='../tex/hello%20world.png?rev=2#preview'),
                           dict(uri='../tex/hello world.png'), dict(uri='../../hero%23blue.webp')],
                   buffers=[dict(uri='./data/%E5%A3%B0.bin')])
        # glTF 2.0 allows vendor extension chunks after the JSON chunk.
        self.write(a, binary(doc, struct.pack('<I4s', 4, b'EXT1') + b'xyz!'))
        self.write(b, json.dumps(dict(images=[dict(uri='tex/hello%20world.png')])))
        self.write('Data/Models/example.gltf', '{"buffers":[{"uri":"../b.bin"}]}')
        expected = {'game-assets/Item/tex/hello world.png': [a, b], 'game-assets/hero#blue.webp': [a],
                    'game-assets/Item/Event/data/声.bin': [a], 'Data/b.bin': ['Data/Models/example.gltf']}
        self.assertEqual(asset_refs.scan(self.root, iter(self.paths)), expected)
        (self.root / 'public' / a).unlink()
        self.assertEqual(asset_refs.scan(self.root, self.paths)['game-assets/Item/tex/hello world.png'], [b])

    def test_network_external_absolute_and_traversal_uris_do_not_enter_graph(self):
        uris = ['https://server/a.png', '//host/file.b', '/absolute.png', 'data:image/png;base64,YQ==',
                'C:/foo.png', 'file:///tmp/a', 'blob:foo', '../../Data/secret', '..%2F..%2Foutside.png',
                '%2F%2Fhost/a.png', '%2e%2e/%2E%2e/game-assets/reentry.png', '%5c..%5Csecret', '#frag']
        self.write('game-assets/Item/a.glb', binary({'images': [{'uri': uri} for uri in uris]}))
        self.assertEqual(asset_refs.scan(self.root, self.paths), {})

    def test_literals_filter_non_runtime_and_non_constant_uses(self):
        self.write('src/app.ts', """
            // 'Item/comment.glb'
            /* "Interface/comment.OZT" */
            import img from './Item/ignore.png';
            export { model } from './Data/Interface/no.png';
            const lazy = import('./game-assets/Item/no.glb');
            const load = require('./game-assets/Item/no.webP');
            const urls = ['Item/blade.glb', './game-assets/Item/blade.glb',
                `Effect/burst.glb`, 'Interface/slot.OZT', "Data/Effect/ref.ozj", "./Data/PBR/a.ktx2?x",
                '/NPC/ghost.glb', 'World1/Tile1.OZJ', 'TerrainLight.OZJ'];
            loadInterfaceSprite("slot.OZT");
            const skip = [`Skill/${n}.glb`, 'Item/' + id + '.glb', folder + 'Item/dynamic.glb',
                'virtual:foo/bar.png', 'game-assets-v097d/Item/v.glb', 'Data-v097d/UI/file.OZT',
                'items/1.png', 'munew-sprites/id.webp', 'https://example.org/model.glb', 'Skill/*.glb'];
        """)
        self.write('src/app.test.ts', "'Item/testing.glb'")
        self.write('src/a.test.jsx', "'Item/test.glb'")
        self.write('src/menu.js', "'Item/blade.glb'")
        self.write('src/__tests__/unrelated.ts', "'Item/unrelated.glb'")
        self.write('game-assets/World1/Tile1.OZJ', b'x').unlink()
        self.assertEqual(asset_refs.scan(self.root, self.paths), {
            'game-assets/Item/blade.glb': ['src/app.ts', 'src/menu.js'],
            'game-assets/Effect/burst.glb': ['src/app.ts'],
            'game-assets/NPC/ghost.glb': ['src/app.ts'],
            'game-assets/World1/Tile1.OZJ': ['src/app.ts'],
            'Data/Interface/slot.OZT': ['src/app.ts'],
            'Data/Effect/ref.ozj': ['src/app.ts'],
            'Data/PBR/a.ktx2': ['src/app.ts'],
        })

    def test_identical_pixels_by_content_not_a_dependency(self):
        a, b, c = 'game-assets/Item/a.glb', 'game-assets/Item/b.glb', 'game-assets/Item/c.gltf'
        shared, owned = b'encoded image', b'private'
        self.write(a, glb(shared, owned, shared))
        self.write(b, glb(shared))
        uri = 'data:image/jpeg;base64,' + base64.b64encode(shared).decode()
        self.write(c, json.dumps(dict(images=[dict(uri=uri)])))
        self.assertEqual(asset_refs.scan(self.root, self.paths), {})
        self.assertEqual(asset_refs.embedded(self.root, iter(self.paths)), {
            hashlib.sha256(shared).hexdigest(): [a, b, c],
            hashlib.sha256(owned).hexdigest(): [a],
        })

    def test_malformed_inputs_and_size_limits_name_the_source(self):
        name = 'game-assets/Item/bad.glb'
        for raw in [b'!', binary({})[:-1], binary({}, b'error'), binary({}, struct.pack('<I4s', 12, b'BIN\0')),
                    binary({'images': [None]}), binary({'buffers': [{'uri': 2}]})]:
            self.write(name, raw)
            with self.assertRaisesRegex(ValueError, 'bad.glb'):
                asset_refs.scan(self.root, self.paths)
        self.write(name, glb(b'example'))
        for cap in ('MAX_JSON', 'MAX_MODEL'):
            with patch.object(asset_refs, cap, 1), self.assertRaisesRegex(ValueError, 'bad.glb'):
                asset_refs.scan(self.root, self.paths)
        self.write('src/big.ts', "'Item/test.glb'")
        with patch.object(asset_refs, 'MAX_SOURCE', 1), self.assertRaisesRegex(ValueError, 'big.ts'):
            asset_refs.scan(self.root, self.paths)

    def test_reject_links_and_unsafe_inputs(self):
        self.write('game-assets/Item/other.glb', glb(b'placeholder'))
        (self.root / 'public/game-assets/Redirect').symlink_to('Item', target_is_directory=True)
        for unsafe in ['game-assets/Redirect/other.glb', 'game-assets/../secret.glb', '/other.glb']:
            with self.assertRaises(ValueError):
                asset_refs.scan(self.root, [unsafe])
        (self.root / 'src').symlink_to('public', target_is_directory=True)
        with self.assertRaises(ValueError):
            asset_refs.scan(self.root, self.paths)

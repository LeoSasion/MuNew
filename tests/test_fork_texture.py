"""A private texture can be edited without changing the original or other models."""
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import asset_refs
import fork_texture
from tests.test_asset_refs import binary


class TextureFork(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.client = Path(tmp.name).resolve()
        self.base = self.client / 'public'
        self.model = 'game-assets/Item/a.glb'
        self.other = 'game-assets/Item/b.glb'
        self.src = 'game-assets/Textures/iron plate.png'
        self.dst = 'game-assets/Private/新 #1%.png'
        self.doc = {
            'asset': {'version': '2.0'},
            'images': [{'uri': '../Textures/iron%20plate.png?v=3#preview'},
                       {'uri': '../Textures/iron plate.png'}, {'uri': 'other.png'},
                       {'bufferView': 0, 'mimeType': 'image/webp'}],
            'bufferViews': [{'buffer': 0, 'byteLength': 4}],
            'buffers': [{'byteLength': 4}],
            'extras': {'keep': '../Textures/iron plate.png'},
        }
        self.tail = struct.pack('<I4s4sI4s4s', 4, b'BIN\0', b'\xffabc', 4, b'VEND', b'ext!')
        self.original = binary(self.doc, self.tail)
        for name, data in [(self.model, self.original), (self.other, self.original), (self.src, b'pixels')]:
            path = self.base / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)

    def test_glb_only_rewrites_images_in_selected_model(self):
        owner = self.base / self.model
        owner.chmod(0o640)
        count = fork_texture.fork(self.client, self.model, self.src, self.dst)
        self.assertEqual(count, 2)
        self.assertEqual(owner.stat().st_mode & 0o777, 0o640)
        raw = owner.read_bytes()
        magic, version, total, n, kind = struct.unpack('<4sIII4s', raw[:20])
        self.assertEqual((magic, version, total, n % 4, kind), (b'glTF', 2, len(raw), 0, b'JSON'))
        self.assertEqual(raw[20+n:], self.tail)
        uri = '../Private/%E6%96%B0%20%231%25.png'
        self.doc['images'][0]['uri'] = uri + '?v=3#preview'
        self.doc['images'][1]['uri'] = uri
        self.assertEqual(json.loads(raw[20:20+n]), self.doc)
        self.assertEqual((self.base / self.other).read_bytes(), self.original)
        self.assertEqual((self.base / self.dst).read_bytes(), b'pixels')
        (self.base / self.dst).write_bytes(b'new pixels')
        self.assertEqual((self.base / self.src).read_bytes(), b'pixels')
        refs = asset_refs.scan(self.client, [self.model, self.other])
        self.assertEqual(refs[self.src], [self.other])
        self.assertEqual(refs[self.dst], [self.model])

    def test_cli_gltf_in_data(self):
        folder = self.client / 'Data'
        folder.mkdir()
        (folder / 'npc.gltf').write_text('{"images":[{"uri":"npc.webp"}]}')
        (folder / 'npc.webp').write_bytes(b'image')
        subprocess.run([sys.executable, '-B', fork_texture.__file__, 'Data/npc.gltf',
                        'Data/npc.webp', 'Data/own.webp', '--client', str(self.client)],
                       capture_output=True, check=True)
        self.assertEqual((folder / 'own.webp').read_bytes(), b'image')
        self.assertEqual(asset_refs.scan(self.client, ['Data/npc.gltf']), {'Data/own.webp': ['Data/npc.gltf']})

    def test_reject_invalid_names_existing_targets_and_links(self):
        (self.base / 'game-assets/Link').symlink_to('Textures', target_is_directory=True)
        (self.base / 'game-assets/link.png').symlink_to('nowhere')
        for dest in ['../escape.png', '/abs.png', 'game-assets/Item/../new.png', 'Data/new.png',
                     'game-assets/Link/other.png', 'game-assets/link.png', 'game-assets/new.jpg',
                     self.other, self.src]:
            with self.subTest(dest=dest), self.assertRaises((ValueError, FileExistsError)):
                fork_texture.fork(self.client, self.model, self.src, dest)
        for model, source in [(self.model, self.other), (self.src, self.src),
                              (self.model, 'game-assets/Link/iron plate.png')]:
            with self.assertRaises(ValueError):
                fork_texture.fork(self.client, model, source, self.dst)
        self.assertEqual((self.base / self.src).read_bytes(), b'pixels')
        self.assertEqual((self.base / self.other).read_bytes(), self.original)
        self.assertEqual((self.base / self.model).read_bytes(), self.original)
        self.assertFalse((self.base / self.dst).exists())

    def test_missing_reference_or_invalid_glb_leaves_no_copy(self):
        for raw in [self.original[:-1], binary({'buffers': [{'uri': '../Textures/iron plate.png'}]}),
                    binary({'images': [{'uri': 'https://host/Textures/iron%20plate.png'}]})]:
            (self.base / self.model).write_bytes(raw)
            with self.assertRaises(ValueError):
                fork_texture.fork(self.client, self.model, self.src, self.dst)
            self.assertEqual((self.base / self.model).read_bytes(), raw)
            self.assertFalse((self.base / self.dst).exists())

    def test_replace_failure_rolls_back_copy(self):
        with patch.object(fork_texture.os, 'replace', side_effect=OSError('cannot replace')):
            with self.assertRaisesRegex(OSError, 'cannot replace'):
                fork_texture.fork(self.client, self.model, self.src, self.dst)
        self.assertEqual((self.base / self.model).read_bytes(), self.original)
        self.assertFalse((self.base / self.dst).exists())
        self.assertFalse(list((self.base / self.model).parent.glob('.fork-*')))

    def test_partial_copy_failure_does_not_touch_owner_or_replacement(self):
        target = self.base / self.dst

        def fail_copy(src, out):
            if src.name == str(self.base / self.src):
                out.write(b'partial')
                if replaced:
                    target.unlink()
                    target.write_bytes(b'other copy')
                raise OSError('failed copy')
            out.write(src.read())

        for replaced in (False, True):
            with patch.object(fork_texture.shutil, 'copyfileobj', side_effect=fail_copy):
                with self.assertRaisesRegex(OSError, 'failed copy'):
                    fork_texture.fork(self.client, self.model, self.src, self.dst)
            self.assertEqual((self.base / self.model).read_bytes(), self.original)
            if replaced:
                self.assertEqual(target.read_bytes(), b'other copy')
            else:
                self.assertFalse(target.exists())

    def test_concurrent_change_is_not_overwritten(self):
        def modify_owner(src, out):
            if src.name == str(self.base / self.src):
                (self.base / self.model).write_bytes(b'edited by somebody else')
            out.write(src.read())

        with patch.object(fork_texture.shutil, 'copyfileobj', side_effect=modify_owner):
            with self.assertRaisesRegex(ValueError, 'changed'):
                fork_texture.fork(self.client, self.model, self.src, self.dst)
        self.assertEqual((self.base / self.model).read_bytes(), b'edited by somebody else')
        self.assertFalse((self.base / self.dst).exists())

"""Synthetic vegetation and a retained GLB sharing one embedded image."""
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import random
import struct
import tempfile
import unittest
from unittest.mock import patch

spec = spec_from_file_location('retirement', Path(__file__).resolve().parents[1] /
                               'tools/lorencia-retirement.py')
audit = module_from_spec(spec)
spec.loader.exec_module(audit)


def model(count, world=1):
    data = random.Random(1).randbytes(2048)
    doc = dict(asset={'version': '2.0'}, buffers=[dict(byteLength=len(data))],
               bufferViews=[dict(buffer=0, byteLength=len(data))],
               images=[dict(name=f'Object{world}/tree_03', bufferView=0)],
               textures=[dict(extensions={'EXT_texture_webp': dict(source=0)})],
               materials=[dict(pbrMetallicRoughness=dict(baseColorTexture=dict(index=0)))],
               accessors=[dict(count=count)],
               meshes=[dict(primitives=[dict(attributes=dict(POSITION=0), material=0)])])
    meta = json.dumps(doc).encode()
    meta += b' ' * (-len(meta) % 4)
    return (struct.pack('<4sIII4s', b'glTF', 2, 28 + len(meta) + len(data), len(meta), b'JSON')
            + meta + struct.pack('<I4s', len(data), b'BIN\0') + data)


class RetirementTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.client = Path(temp.name)
        self.public = self.client / 'public'
        for edition in (audit.S6, audit.OTHER):
            folder = self.public / edition
            folder.mkdir(parents=True)
            (folder / 'Tree03.glb').write_bytes(model(819))
            (folder / 'Tree05.glb').write_bytes(model(255))
        (self.client / 'src').mkdir()
        (self.client / 'src/game.ts').write_text("load('Object1/Tree05.glb')")
        profile = patch.object(audit, 'PROFILE', {'Tree03.glb': (2, [('tree_03', 819)])})
        profile.start()
        self.addCleanup(profile.stop)

    def test_measures_archive_without_changing_either_edition(self):
        initial = audit.release.inventory(self.public)
        data = audit.audit(self.client)
        self.assertEqual(initial, audit.release.inventory(self.public))
        self.assertEqual(data['actual_removed_bytes'], 0)
        self.assertEqual(data['s6']['identical_v097d'], 2)
        storage = data['dual_edition_compact_storage']
        self.assertTrue(storage['restored_verified'])
        self.assertEqual(storage['original_paths'], 4)
        self.assertEqual(storage['physical_files'], 2)
        self.assertEqual(storage['delta'], storage['before'] - storage['including_catalog'])
        self.assertEqual(data['hypothetical']['raw'], len(model(819)))
        self.assertEqual(data['static_references'], {audit.S6 + 'Tree05.glb': ['src/game.ts']})
        self.assertEqual(data['embedded_images_shared_with_retained'],
                         [[audit.S6 + 'Tree03.glb', audit.S6 + 'Tree05.glb']])
        for row in data['hypothetical']['archives'].values():
            self.assertEqual(row['delta'], row['before'] - row['after'])
            self.assertLess(row['delta'], len(model(819)))

    def test_unsupported_geometry_blocks_the_scenario(self):
        (self.public / audit.S6 / 'Tree03.glb').write_bytes(model(255))
        with self.assertRaisesRegex(ValueError, 'Unexpected S6'):
            audit.audit(self.client)

    def test_map_counts_do_not_multiply_file_sizes(self):
        with patch.object(audit, 'placements', return_value={'2': 22, '4': 20}):
            data = audit.audit(self.client, True)
        self.assertEqual(data['s6']['world1_placements'], 42)
        self.assertEqual(data['profile_placements'], 22)
        self.assertEqual(data['hypothetical']['raw'], len(model(819)))

    def add_world(self, world=3, legacy=False):
        s6, other = audit.prefixes(world)
        for prefix in ((s6, other) if legacy else (s6,)):
            folder = self.public / prefix
            folder.mkdir(parents=True)
            (folder / 'Tree03.glb').write_bytes(model(819, world))
            (folder / 'Tree05.glb').write_bytes(model(255, world))
        return s6

    def test_another_world_never_inherits_lorencia_candidates_or_legacy_files(self):
        self.add_world()
        initial = audit.release.inventory(self.public)
        with patch.object(audit, 'placements', return_value={'2': 10, '4': 12}) as read:
            data = audit.audit(self.client, True, world=3)
            self.assertEqual(read.call_args.args[2], 3)
        self.assertEqual(data['s6']['world_placements'], 22)
        self.assertEqual(data['s6']['glbs'], 2)
        self.assertEqual(data['profile'], {})
        self.assertEqual(data['profile_placements'], 0)
        self.assertEqual(data['hypothetical']['archives']['s6']['delta'], 0)
        self.assertEqual(data['static_references'], {})
        self.assertIsNone(data['dual_edition_compact_storage'])
        self.assertEqual(initial, audit.release.inventory(self.public))

    def test_world_specific_profile_and_cross_edition_recovery(self):
        prefix = self.add_world(8, legacy=True)
        profile = self.client / 'profile.json'
        profile.write_text(json.dumps({'world': 8, 'models': {'Tree03.glb': [2, [['tree_03', 819]]]}}))
        with patch.object(audit, 'placements', return_value={'2': 34, '4': 9}):
            data = audit.audit(self.client, True, world=8, profile_path=profile)
        self.assertEqual(list(data['profile']), [prefix + 'Tree03.glb'])
        self.assertEqual(data['profile_placements'], 34)
        self.assertEqual(data['s6']['identical_v097d'], 2)
        self.assertTrue(data['dual_edition_compact_storage']['restored_verified'])
        self.assertEqual(data['actual_removed_bytes'], 0)
        with self.assertRaisesRegex(ValueError, 'World1'):
            audit.audit(self.client, profile_path=profile)
        (self.public / prefix / 'Tree03.glb').write_bytes(model(819, 1))
        with self.assertRaisesRegex(ValueError, 'Object8'):
            audit.audit(self.client, world=8, profile_path=profile)

    def test_rejects_bad_profile_before_counting_or_archiving(self):
        profile = self.client / 'profile.json'
        entry = [2, [['tree_03', 819]]]
        for entries in ({'../Tree03.glb': entry},
                        {'Tree03.glb': entry, 'Tree05.glb': entry},
                        {'Tree03.glb': [2, []]},
                        {'Tree03.glb': [2, [['a', -1]]]}):
            profile.write_text(json.dumps({'world': 1, 'models': entries}))
            with self.subTest(entries=entries), self.assertRaises(ValueError):
                audit.audit(self.client, profile_path=profile)

    def test_missing_model_directory_and_terrain_have_separate_errors(self):
        with self.assertRaisesRegex(ValueError, 'World directory'):
            audit.audit(self.client, world=0)
        with self.assertRaisesRegex(ValueError, 'Missing S6 Object3'):
            audit.audit(self.client, world=3)
        self.add_world()
        self.assertIsNone(audit.audit(self.client, world=3)['s6']['world_placements'])
        with self.assertRaisesRegex(ValueError, 'EncTerrain3.obj'):
            audit.audit(self.client, True, world=3)

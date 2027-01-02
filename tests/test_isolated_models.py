"""A GLB's bytes alone determine its isolated cache entry."""
import gzip
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import compact
from model_replay import catalog
import models
import release
from tests.test_model_codec import model
from tests.test_models import glb, noise


class IsolatedModels(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.client = Path(temp.name)
        (self.client / '.git').mkdir()
        self.state = self.client / '.git/munew-model-cache.json'
        self.public = self.client / 'public'
        self.dest = self.public / 'munew-models'
        self.texture = noise(1)
        self.image = self.dest / (models.digest(self.texture)[:32] + '.img')

    def add(self, name, data):
        path = self.public / 'game-assets' / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def pack(self, **options):
        models.pack_models(self.client, core=True, isolated=True, **options)

    def entry(self, path):
        folder, key = models.catalog_key(path)
        return catalog((self.dest / (folder + '.json')).read_bytes()).get(key)

    def snapshot(self, path):
        entry = self.entry(path)
        body = entry[1] if isinstance(entry[1], str) else entry[1][0]
        files = [self.dest / (body + '.bin')]
        files.extend(self.dest / (k + '.img') for _, _, k in entry[3])
        return entry, {f.name: (f.stat().st_mtime_ns, f.read_bytes()) for f in files}

    def test_shared_texture_trial_is_local_to_each_cold_build(self):
        for name in ('Object1/a.glb', 'Object2/b.glb'):
            self.add(name, glb(self.texture, label=name))
        for _ in range(2):
            self.state.unlink(missing_ok=True)
            with patch.object(gzip, 'compress', wraps=gzip.compress) as compress:
                self.pack()
            self.assertEqual(sum(c.args[0] == self.texture for c in compress.call_args_list), 1)
            self.assertEqual(self.image.read_bytes(), self.texture)

    def test_geometry_reuses_the_uncompressed_mask(self):
        path = self.add('Object1/mesh.glb', model(3, texture=True, positions=True))
        with patch.object(gzip, 'decompress', side_effect=AssertionError('redundant decode')):
            self.pack()
        self.assertIsNotNone(self.entry(path))

    def test_owner_count_rename_and_peer_edits_do_not_change_other_models(self):
        geometry = noise(3)
        original = glb(self.texture, label='keep', buffers=[geometry])
        keep = self.add('Item/Shop/keep.glb', original)
        self.pack()
        before = self.snapshot(keep)
        self.assertEqual(self.image.read_bytes(), self.texture)
        self.assertEqual(len(before[1]), 2)
        # Would qualify for bundles and cross-map texture sharing in grouped mode.
        peer = self.add('Item/Shop/peer.glb', glb(self.texture, label='peer', buffers=[geometry]))
        self.pack()
        self.assertEqual(self.snapshot(keep), before)
        other = self.add('Object2/tree.glb', glb(self.texture, noise(5), label='tree'))
        self.pack(gear_textures={self.image.stem})
        self.assertEqual(self.snapshot(keep), before)
        other_before = self.snapshot(other)
        peer.write_bytes(glb(self.texture, label='peer', buffers=[noise(4)]))
        self.pack()
        self.assertEqual(self.snapshot(keep), before)
        self.assertEqual(self.snapshot(other), other_before)
        peer_before = self.snapshot(peer)
        peer.write_bytes(glb(noise(2), label='peer', buffers=[noise(4)]))
        self.pack()
        self.assertEqual(self.snapshot(keep), before)
        self.assertEqual(self.snapshot(other), other_before)
        # Replacing a same-size texture does not even rewrite the edited GLB's body.
        self.assertEqual(self.entry(peer)[1], peer_before[0][1])
        other.unlink()
        self.state.unlink()  # Recheck the transition to a single owner from a cold build.
        self.pack()
        self.assertEqual(self.snapshot(keep), before)
        old = keep
        keep = keep.rename(keep.with_name('renamed-to-a-longer-name.glb'))
        peer.unlink()
        self.pack()
        self.assertIsNone(self.entry(old))
        self.assertEqual(self.snapshot(keep), before)
        self.assertEqual(keep.read_bytes(), original)
        keep.unlink()
        self.pack()
        self.assertFalse(self.image.exists())
        self.assertFalse(list(self.dest.glob('*.bin')))

    def test_incremental_build_checks_contents_and_recovers_from_damaged_state(self):
        keep = self.add('Object1/tree.glb', glb(self.texture))
        peer = self.add('Object2/rock.glb', glb(noise(2)))
        self.pack()
        before = self.snapshot(keep)
        with patch.object(models, 'isolated_model', wraps=models.isolated_model) as encode:
            self.pack()
            peer = peer.rename(peer.with_name('renamed.glb'))
            self.pack()
            encode.assert_not_called()
            peer.write_bytes(glb(noise(3)))
            self.pack()
            self.assertEqual(encode.call_count, 1)
            for name, (_, data) in before[1].items():
                encode.reset_mock()
                target = self.dest / name
                target.write_bytes(bytes(len(data)))
                self.pack()
                self.assertEqual(target.read_bytes(), data)
                self.assertEqual(encode.call_count, 1)
            for damaged in ('{', '{"records": []}', self.state.read_text().replace('"digest":', '"old":')):
                encode.reset_mock()
                self.state.write_text(damaged)
                self.pack()
                self.assertEqual(encode.call_count, 2)
                self.assertEqual(self.entry(keep), before[0])
            # Even a well-formed index with an incomplete chunk list must
            # never cause cleanup to remove a live texture.
            encode.reset_mock()
            index = json.loads(self.state.read_bytes())
            del index['records'][before[0][0]][2][self.image.name]
            index['digest'] = models.digest(models.model_codec.compact(index['records']))
            self.state.write_text(json.dumps(index))
            self.pack()
            self.assertEqual(encode.call_count, 1)
            self.assertEqual(self.image.read_bytes(), self.texture)

    def test_exclusion_applies_to_exact_public_path_in_both_modes(self):
        target = self.add('Item/Shop/hat.glb', glb(self.texture, label='shop'))
        other = self.add('Item/Event/hat.glb', glb(self.texture, label='event'))
        self.add('Object1/statue.glb', glb(self.texture, label='statue'))
        for isolated in (False, True):
            models.pack_models(self.client, core=True, isolated=isolated)
            self.assertIsNotNone(self.entry(target))
            models.pack_models(self.client, core=True, isolated=isolated,
                               exclude={'game-assets/Item/Shop/hat.glb'})
            self.assertIsNone(self.entry(target))
            self.assertIsNotNone(self.entry(other))
            self.assertTrue(target.is_file())

    def test_compressible_and_tiny_textures_stay_inline_without_private_state(self):
        (self.client / '.git').rmdir()
        path = self.add('NPC/cheap.glb', glb(bytes(131072), noise(2)[:2000]))
        self.pack()
        self.assertIsNone(self.entry(path))
        self.assertFalse(list(self.dest.glob('*.img')))
        self.assertFalse(self.state.parent.exists())

    def test_lossless_body_and_typed_replay(self):
        typed = self.add('Item/Event/a.glb', model(1, texture=True, predictions=True))
        plain = self.add('Effect/Fire/b.glb', glb(self.texture, buffers=[noise(8)]))
        self.pack()
        self.assertIsInstance(self.entry(typed)[1], list)
        entry = self.entry(plain)
        raw = bytearray(gzip.decompress((self.dest / (entry[1] + '.bin')).read_bytes()))
        for at, size, key in entry[3]:
            raw[at:at+size] = (self.dest / (key + '.img')).read_bytes()
        self.assertEqual(bytes(raw), plain.read_bytes())
        out, built = self.client / 'compact', self.client / 'built'
        compact.pack(self.public, out, model_replay=True)
        rows = json.loads(gzip.decompress((out / compact.INDEX).read_bytes()))[2]
        virtual = [r[3][2] for r in rows if len(r) == 5 and r[4] == release.REPLAY]
        self.assertCountEqual(virtual, ['glb', 'pred'])
        compact.unpack(out, built)
        self.assertEqual(release.inventory(built), release.inventory(self.public))

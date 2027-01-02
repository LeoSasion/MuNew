"""Verify the optional model cache with synthetic GLBs only."""
import base64
from collections import Counter
import gzip
import json
from pathlib import Path
import random
import struct
import tempfile
import unittest
from unittest.mock import patch

import gear
import models
import prepare


def glb(*images, label='test', buffers=()):
    data = bytearray(b'PROP')
    views = []
    for image in (*images, *buffers):
        views.append({'buffer': 0, 'byteOffset': len(data), 'byteLength': len(image)})
        data += image
        data += b'\0' * (-len(data) % 4)
    doc = {'asset': {'version': '2.0', 'generator': label},
           'buffers': [{'byteLength': len(data)}], 'bufferViews': views,
           'images': [{'bufferView': i, 'mimeType': 'image/webp'} for i in range(len(images))]}
    header = json.dumps(doc).encode()
    header += b' ' * (-len(header) % 4)
    return (struct.pack('<4sIII4s', b'glTF', 2, 28 + len(header) + len(data), len(header), b'JSON')
            + header + struct.pack('<I4s', len(data), b'BIN\0') + data)


def noise(seed):
    rng = random.Random(seed)
    return bytes(rng.randrange(256) for _ in range(8123))


class ModelTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.client = Path(temp.name)
        (self.client / '.git').mkdir()
        self.dest = self.client / 'public/munew-models'
        self.first = self.client / 'public/game-assets/Object1/tree.glb'
        self.second = self.client / 'public/game-assets/Object2/rock.glb'
        for n, path in enumerate((self.first, self.second)):
            path.parent.mkdir(parents=True)
            path.write_bytes(glb(noise(0), noise(1+n), noise(3), label=str(n)))

    def entry(self, path):
        index = self.dest / (path.parent.name + '.json')
        return json.loads(index.read_text()).get(path.name)

    def test_growing_bundle_decodes_each_accepted_body_once(self):
        self.second.unlink()
        for i in range(6):
            path = self.first if not i else self.first.with_name(f'tree{i}.glb')
            path.write_bytes(glb(noise(0), label=str(i)))
        with patch.object(gzip, 'decompress', wraps=gzip.decompress) as decode:
            models.pack_models(self.client)
        self.assertEqual(decode.call_count, 6)
        self.assertEqual(len(list(self.dest.glob('*.bin'))), 1)

    def test_nested_item_and_effect_keep_distinct_names(self):
        files = {}
        for name in ('Item/a.glb', 'Item/Event/a.glb', 'Effect/Fire/a.glb', 'Skill/a.glb', 'Logo/a.glb'):
            source = self.first.parents[1] / name
            source.parent.mkdir(parents=True, exist_ok=True)
            data = glb(noise(0), noise(3), label=name)
            source.write_bytes(data)
            files[name] = models.digest(data)
        (self.first.parents[1] / 'Item/Alias').symlink_to(self.first.parent, target_is_directory=True)
        models.pack_models(self.client)
        self.assertFalse((self.dest / 'Item.json').exists())
        models.pack_models(self.client, core=True)
        for name, sha in files.items():
            folder, key = name.split('/', 1)
            entries = json.loads((self.dest / (folder + '.json')).read_bytes())
            self.assertEqual(entries[key][0], sha)
            self.assertNotIn('Alias/tree.glb', entries)
        # Opting out unlinks generated chunks only after publishing empty catalogs.
        models.pack_models(self.client, core=False, scene=False)
        self.assertEqual(json.loads((self.dest / 'Item.json').read_bytes()), {})
        self.assertFalse(list(self.dest.glob('*.bin')))

    def test_shared_across_maps_round_trip(self):
        models.pack_models(self.client)
        self.assertEqual(len(list(self.dest.glob('*.img'))), 1)
        before = 0
        for path in (self.first, self.second):
            sha, name, size, regions = self.entry(path)
            restored = bytearray(gzip.decompress((self.dest / (name + '.bin')).read_bytes()))
            self.assertEqual(len(restored), size)
            self.assertEqual(len(regions), 2)
            for offset, length, key, start, total in regions:
                image = (self.dest / (key + '.img')).read_bytes()
                self.assertEqual(models.digest(image)[:32], key)
                self.assertEqual(len(image), total)
                self.assertEqual(total, 2 * length)
                restored[offset:offset+length] = image[start:start+length]
            self.assertEqual(models.digest(restored), sha)
            self.assertEqual(restored, path.read_bytes())
            before += len(gzip.compress(restored, compresslevel=9))
        self.assertLess(sum(p.stat().st_size for p in self.dest.iterdir()), before)

    def test_only_published_gear_textures_leave_the_model_atlas(self):
        # A lossless WebP with an extra RIFF chunk, large enough to share.
        icon = base64.b64decode('UklGRh4AAABXRUJQVlA4TBEAAAAvAUAAAAdQ7yr0of+BiOh/AAA=')

        def webp(seed):
            payload = noise(seed)[:-1]
            rest = icon[8:] + struct.pack('<4sI', b'JUNK', len(payload)) + payload
            return b'RIFF' + struct.pack('<I', len(rest)) + rest

        common, unlisted, other = map(webp, range(3))
        player = self.first.parents[1] / 'Player'
        player.mkdir()
        malformed = bytearray(other)
        malformed[12:16] = b'FAKE'
        for slot in gear.SLOTS[:3]:
            (player / f'{slot}Class01.glb').write_bytes(glb(common, malformed, label=slot))
        # An isolated slot cannot produce an equipment pack.
        (player / 'HelmClass02.glb').write_bytes(glb(unlisted))
        self.first.write_bytes(glb(common, unlisted, other, label='A'))
        self.second.write_bytes(glb(other, common, unlisted, label='B'))
        originals = {p: p.read_bytes() for p in self.first.parents[1].glob('*/*.glb')}
        keys = gear.pack_gear(self.client)
        key = models.digest(common)[:32]
        self.assertEqual(keys, {key})

        models.pack_models(self.client)
        [atlas] = self.dest.glob('*.img')
        self.assertEqual(atlas.stat().st_size, len(common) + len(unlisted) + len(other))
        models.pack_models(self.client, gear_textures=keys)
        self.assertFalse(atlas.exists())
        self.assertEqual((self.dest / (key + '.img')).read_bytes(), common)
        [rest] = (p for p in self.dest.glob('*.img') if p.stem != key)
        self.assertEqual(rest.stat().st_size, len(unlisted) + len(other))
        for path in (self.first, self.second):
            sha, body, size, parts = self.entry(path)
            restored = bytearray(gzip.decompress((self.dest / (body + '.bin')).read_bytes()))
            self.assertEqual(len(restored), size)
            self.assertCountEqual([part[2] for part in parts], [key, rest.stem, rest.stem])
            for at, length, name, *span in parts:
                data = (self.dest / (name + '.img')).read_bytes()
                self.assertEqual(len(span), 0 if name == key else 2)
                start = span[0] if span else 0
                restored[at:at+length] = data[start:start+length]
            self.assertEqual(models.digest(restored), sha)
            self.assertEqual(restored, originals[path])
        for path, raw in originals.items():
            self.assertEqual(path.read_bytes(), raw)

    def test_cross_map_small_images_join_only_when_worth_a_request(self):
        a, b = noise(5)[:822], noise(6)[:320]
        self.first.write_bytes(glb(a, b, label='A'))
        self.second.write_bytes(glb(b, a, label='B'))
        models.pack_models(self.client)
        [image] = self.dest.glob('*.img')
        atlas = image.read_bytes()
        self.assertEqual(len(atlas), len(a) + len(b))
        for path in (self.first, self.second):
            _, _, _, parts = self.entry(path)
            self.assertEqual(len(parts), 2)
            for at, n, key, offset, total in parts:
                self.assertEqual(total, len(atlas))
                self.assertEqual(key, image.stem)
                self.assertEqual(atlas[offset:offset+n], path.read_bytes()[at:at+n])
        # A second reference to one small image is not an extra consumer.
        self.first.write_bytes(glb(a, a))
        self.second.write_bytes(glb(a))
        models.pack_models(self.client)
        self.assertFalse(list(self.dest.glob('*.img')))

    def test_atlas_requires_equal_consumers_and_stays_bounded(self):
        extra = self.first.parents[1] / 'Object3/prop.glb'
        extra.parent.mkdir()
        extra.write_bytes(glb(noise(0), label='third'))
        models.pack_models(self.client)
        for path in (self.first, self.second, extra):
            self.assertTrue(all(len(part) == 3 for part in self.entry(path)[3]))
        extra.unlink()
        with patch.object(models, 'MAX_BUNDLE', 2 * len(noise(0)) - 1):
            models.pack_models(self.client)
            self.assertEqual(len(list(self.dest.glob('*.img'))), 2)
            for path in (self.first, self.second):
                self.assertTrue(all(len(part) == 3 for part in self.entry(path)[3]))

    def test_bundles_close_models_and_keeps_cross_map_reuse(self):
        third = self.first.with_name('leaf.glb')
        self.first.write_bytes(glb(noise(0), noise(4), label='branch'))
        third.write_bytes(glb(noise(4), noise(0), label='leaf'))
        models.pack_models(self.client)
        self.assertEqual(len(list(self.dest.glob('*.bin'))), 2)
        self.assertEqual(len(list(self.dest.glob('*.img'))), 1)
        self.assertIsInstance(self.entry(self.second)[1], str)
        for path in [self.first, third]:
            sha, (name, cursor, total, *_), size, parts = self.entry(path)
            payload = gzip.decompress((self.dest / (name + '.bin')).read_bytes())
            self.assertEqual(len(payload), total)
            self.assertLessEqual(total, models.MAX_BUNDLE)
            self.assertEqual(sum(isinstance(k, int) for _, _, k in parts), 1)
            restored = bytearray()
            for at, n, k in parts:
                gap = at - len(restored)
                restored += payload[cursor:cursor+gap]
                cursor += gap
                restored += (payload[k:k+n] if isinstance(k, int)
                             else (self.dest / (k + '.img')).read_bytes())
            restored += payload[cursor:cursor+size-len(restored)]
            self.assertEqual(restored, path.read_bytes())
            self.assertEqual(models.digest(restored), sha)
        # Rebuild after removing a member. The old bundle must be retired.
        third.unlink()
        models.pack_models(self.client)
        self.assertFalse((self.dest / (name + '.bin')).exists())
        self.assertIsInstance(self.entry(self.first)[1], str)

    def test_pairs_large_shared_views_in_existing_numeric_slots(self):
        other = self.first.with_name('leaf.glb')
        # The map next door still uses this image, so it must stay external.
        texture = noise(0)
        common = [noise(5), noise(6)[:-200]]
        self.first.write_bytes(glb(texture, buffers=[*common, noise(7)[:2048]]))
        other.write_bytes(glb(texture, label='leaf', buffers=[*reversed(common), noise(8)[:2048]]))
        models.pack_models(self.client)
        self.assertEqual(len(list(self.dest.glob('*.img'))), 1)
        self.assertEqual(len(list(self.dest.glob('*.bin'))), 2)
        self.assertIsInstance(self.entry(self.second)[1], str)
        key = self.entry(self.first)[1][0]
        payload = gzip.decompress((self.dest / (key + '.bin')).read_bytes())
        for block in common:
            self.assertEqual(payload.count(block), 1)
        for path in (self.first, other):
            sha, (body, cursor, size, *_), total, parts = self.entry(path)
            self.assertEqual((body, size), (key, len(payload)))
            self.assertEqual([type(k) for _, _, k in parts], [str, int, int])
            restored = bytearray()
            for at, n, ref in parts:
                gap = at - len(restored)
                restored += payload[cursor:cursor+gap]
                cursor += gap
                restored += (payload[ref:ref+n] if isinstance(ref, int)
                             else (self.dest / (ref + '.img')).read_bytes())
            restored += payload[cursor:cursor+total-len(restored)]
            self.assertEqual(restored, path.read_bytes())
            self.assertEqual(models.digest(restored), sha)
        # An expensive neighbour must not invalidate a cheap single read.
        with patch.object(models, 'MAX_EXTRA', 0):
            models.pack_models(self.client)
            self.assertIsInstance(self.entry(other)[1], str)

    def test_bundle_shares_small_images_outside_deflate_window_and_reports_cold_cost(self):
        other = self.first.with_name('leaf.glb')
        # The large image stays external for the other map. The two tiny
        # textures have different order and sit >32 KiB apart in the bundle.
        small = [noise(8)[:996], noise(9)[:186]]
        for i, path in enumerate((self.first, other)):
            ordered = small if i == 0 else list(reversed(small))
            path.write_bytes(glb(noise(0), *ordered, buffers=[bytes(40000) + noise(10+i)[:2100]]))
        models.pack_models(self.client)
        self.assertEqual(len(list(self.dest.glob('*.img'))), 1)
        for path in (self.first, other):
            _, (name, cursor, total, extra), size, parts = self.entry(path)
            packed = (self.dest / (name + '.bin')).read_bytes()
            data = gzip.decompress(packed)
            self.assertEqual(total, len(data))
            self.assertEqual([type(key) for _, _, key in parts], [str, int, int])
            cold = len(packed) + len(noise(0))
            self.assertEqual(extra, cold - len(gzip.compress(path.read_bytes(), compresslevel=9)))
            self.assertTrue(512 < extra <= models.MAX_EXTRA)
            for image in small:
                self.assertEqual(data.count(image), 1)
            out = bytearray()
            for at, n, key in parts:
                gap = at - len(out)
                out.extend(data[cursor:cursor+gap])
                cursor += gap
                out.extend(data[key:key+n] if type(key) is int else (self.dest / (key + '.img')).read_bytes())
            out.extend(data[cursor:cursor+size-len(out)])
            self.assertEqual(out, path.read_bytes())

    def test_small_textures_only_share_within_one_folder_without_external_requests(self):
        image = noise(5)[:1024]
        for path in (self.first, self.second):
            path.write_bytes(glb(image, label=path.name))
        models.pack_models(self.client)
        self.assertIsNone(self.entry(self.first))
        other = self.first.with_name('other.glb')
        self.second.rename(other)
        with patch.object(models, 'MAX_BUNDLE', 2*len(self.first.read_bytes()) - 1):
            models.pack_models(self.client)
            self.assertIsNone(self.entry(self.first))
        models.pack_models(self.client)
        self.assertEqual(len(list(self.dest.glob('*.bin'))), 1)
        self.assertFalse(list(self.dest.glob('*.img')))
        for path in (self.first, other):
            _, (key, cursor, total), size, [(at, n, offset)] = self.entry(path)
            data = gzip.decompress((self.dest / (key + '.bin')).read_bytes())
            self.assertEqual(total, len(data))
            self.assertEqual(data[offset:offset+n], image)
            self.assertEqual(data[cursor:cursor+at] + image + data[cursor+at:cursor+size-n],
                             path.read_bytes())

    def test_small_bundle_rejects_overlaps_slot_overflow_and_cheaper_packed_singles(self):
        pair = [self.first, self.first.with_name('other.glb')]
        for path in pair:
            raw = glb(noise(10)[:1024], noise(11)[:64], label=path.name)
            path.write_bytes(raw.replace(b'"byteOffset": 1028', b'"byteOffset": 1012'))
        models.pack_models(self.client)
        self.assertIsNone(self.entry(self.first))
        for path in pair:
            path.write_bytes(glb(noise(10)[:1024], noise(11)[:768], label=path.name))
        with patch.object(models, 'MAX_IMAGES', 1):
            models.pack_models(self.client)
            self.assertIsNone(self.entry(self.first))
        fake = models.Recipe('a'*64, ['b'*32, 128], 1500, [])
        with patch.object(models, 'packed_model', return_value=(1800, b'tiny', fake)):
            models.pack_models(self.client)
            self.assertEqual(self.entry(self.first)[1], fake.body)

    def test_large_views_do_not_merge_across_maps_or_overflow_slot_limit(self):
        buffers = [noise(4), noise(5)]
        for path in (self.first, self.second):
            path.write_bytes(glb(noise(1), label=path.name, buffers=buffers))
        models.pack_models(self.client)
        self.assertIsInstance(self.entry(self.first)[1], str)
        other = self.first.with_name('nearby.glb')
        self.second.rename(other)
        with patch.object(models, 'MAX_IMAGES', 2):
            models.pack_models(self.client)
            self.assertIsInstance(self.entry(self.first)[1], str)
        models.pack_models(self.client)
        self.assertEqual(self.entry(self.first)[1][0], self.entry(other)[1][0])
        self.assertEqual(len(self.entry(other)[3]), 3)

    def test_respects_bundle_size_and_cold_read_limits(self):
        third = self.first.with_name('leaf.glb')
        for path in [self.first, third]:
            path.write_bytes(glb(noise(7), label=path.name))
        with patch.object(models, 'MAX_BUNDLE', len(self.first.read_bytes()) + 1):
            models.pack_models(self.client)
            self.assertIsInstance(self.entry(third)[1], str)
        with patch.object(models, 'MAX_EXTRA', 0):
            models.pack_models(self.client)
            self.assertIsInstance(self.entry(third)[1], str)
        models.pack_models(self.client)
        self.assertIsInstance(self.entry(third)[1], list)
        self.assertFalse(list(self.dest.glob('*.img')))

    def test_catalog_size_and_member_cap(self):
        self.second.unlink()
        for i in range(14):
            self.first.with_name(f'prop{i}.glb').write_bytes(glb(noise(7), label=str(i)))
        models.pack_models(self.client)
        encoded = (self.dest / 'Object1.json').read_bytes()
        index = json.loads(encoded)
        decoded = gzip.decompress(base64.b64decode(index['gzip']))
        self.assertLess(len(encoded), len(decoded))
        self.assertEqual(len(decoded), index['size'])
        groups = Counter()
        for _, body, _, _ in json.loads(decoded).values():
            if isinstance(body, list):
                groups[body[0]] += 1
        self.assertGreater(len(groups), 1)
        self.assertLessEqual(max(groups.values()), models.MAX_MEMBERS)
        models.pack_models(self.client)
        self.assertEqual(encoded, (self.dest / 'Object1.json').read_bytes())

    def test_filters_bad_chunks_and_small_images(self):
        raw = self.first.read_bytes()
        for bad in [raw[:19], raw[:-1], raw.replace(b'glTF', b'XXXX'),
                    raw.replace(b'BIN\0', b'FAKE'), raw.replace(b'"bufferView": 0', b'"bufferView": 9'),
                    raw.replace(b'"byteLength": 8123', b'"byteLength": 9999'), glb(b'tiny')]:
            self.assertEqual(models.images(bad), [])

    def test_no_gain_after_other_models_decline(self):
        self.first.write_bytes(glb(bytes(81920), noise(99)))
        self.second.write_bytes(glb(bytes(81920)))
        third = self.first.with_name('other.glb')
        third.write_bytes(glb(noise(99)))
        models.pack_models(self.client)
        self.assertFalse(list(self.dest.glob('*.img')))
        self.assertIsNone(self.entry(third))

    def test_repair_and_retire_only_verified_chunks(self):
        # Keep both URLs separate for the cleanup test.
        limits = patch.object(models, 'MAX_BUNDLE', len(noise(0)))
        limits.start()
        self.addCleanup(limits.stop)
        models.pack_models(self.client)
        images = list(self.dest.glob('*.img'))
        original = images[0].read_bytes()
        images[0].write_bytes(b'broken')
        models.pack_models(self.client)
        self.assertEqual(images[0].read_bytes(), original)
        images[0].write_bytes(b'local')
        self.second.unlink()
        models.pack_models(self.client)
        self.assertIsNone(self.entry(self.first))
        self.assertIsNone(self.entry(self.second))
        self.assertEqual(images[0].read_bytes(), b'local')
        self.assertFalse(images[1].exists())

    def test_no_redirected_cache(self):
        self.dest.symlink_to(self.client)
        with self.assertRaises(ValueError):
            models.pack_models(self.client)

    def test_install_only_builds_when_selected_and_preserves_selection(self):
        state = self.client / '.git/state'
        with patch.multiple(prepare, WORK=self.client, STATE=state), patch.object(prepare, 'git', return_value=''), \
                patch.object(prepare, 'pack_models') as build:
            prepare.install({}, {}, True)
            build.assert_not_called()
            prepare.install({}, {}, True, shared_models=True)
            build.assert_called_once_with(self.client, isolated=True)
            prepare.install({}, json.loads(state.read_text()), True)
            self.assertEqual(build.call_count, 2)

    def test_core_only_persists_and_can_be_disabled(self):
        state = self.client / '.git/state'
        with patch.multiple(prepare, WORK=self.client, STATE=state), patch.object(prepare, 'git', return_value=''), \
                patch.object(prepare, 'pack_models') as build:
            prepare.install({}, {}, True, shared_core=True)
            build.assert_called_once_with(self.client, isolated=True, core=True, scene=False)
            prepare.install({}, json.loads(state.read_text()), True)
            build.assert_called_with(self.client, isolated=True, core=True, scene=False)
            prepare.install({}, json.loads(state.read_text()), True, shared_core=False)
            build.assert_called_with(self.client, isolated=True, core=False, scene=False)
            build.reset_mock()
            prepare.install({}, json.loads(state.read_text()), True)
            build.assert_not_called()

    def test_install_passes_published_textures_only_with_shared_gear(self):
        state = self.client / '.git/state'
        keys = {models.digest(noise(0))[:32]}
        with patch.multiple(prepare, WORK=self.client, STATE=state), patch.object(prepare, 'git', return_value=''), \
                patch.object(prepare, 'pack_gear', return_value=keys) as equipment, \
                patch.object(prepare, 'pack_models') as build:
            prepare.install({}, {}, True, shared_models=True)
            equipment.assert_not_called()
            build.assert_called_once_with(self.client, isolated=True)
            build.reset_mock()
            prepare.install({}, {}, True, shared_models=True, shared_gear=True)
            equipment.assert_called_once_with(self.client, isolated=True)
            build.assert_called_once_with(self.client, isolated=True)
            build.reset_mock()
            prepare.install({}, json.loads(state.read_text()), True, isolate_assets=False)
            build.assert_called_once_with(self.client, isolated=False, gear_textures=keys)

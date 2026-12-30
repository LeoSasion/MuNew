"""Synthetic OZT fixtures, no game data required."""
import json
import random
import struct
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import art


def ozt(size, pixels, depth=4, top=True):
    header = bytearray(22)
    header[4], header[6] = 2, 2
    struct.pack_into('<HHBB', header, 16, size, size, depth * 8, 32 if top else 0)
    rows = range(size) if top else reversed(range(size))
    return bytes(header) + b'id' + b''.join(
        bytes((b, g, r, a)[:depth]) for y in rows
        for r, g, b, a in pixels[y*size:(y+1)*size]
    )


def icon():
    rng = random.Random(784)
    colors = [(25, 20, 60, 0), (50, 20, 60, 0), (50, 20, 60, 130), (50, 20, 60, 255)]
    return [rng.choice(colors) for _ in range(64 * 64)]


class ImageTests(unittest.TestCase):
    def test_indexed_without_pillow(self):
        pixels = icon()
        with patch.object(art, 'Image', None):
            data, ext = art.smallest(art.png(ozt(64, pixels)))
            self.assertEqual(ext, '.png')
            self.assertIn(b'PLTE', data)
            self.assertIn(b'tRNS', data)
            with patch.object(art, 'indexed_png', return_value=None):
                self.assertLess(len(data), len(art.png(ozt(64, pixels))))

    def test_more_than_256_colors_stays_truecolor(self):
        pixels = [(x, y, 0, 255) for y in range(32) for x in range(32)]
        self.assertEqual(art.png(ozt(32, pixels))[25], 6)

    @unittest.skipUnless(art.Image and art.features.check('webp'), 'WebP optional')
    def test_small_webp_beats_png_below_the_old_threshold(self):
        source = art.png(ozt(32, [(90, 23, 88, 255)] * 1024))
        self.assertLess(len(source), 256)
        data, ext = art.smallest(source)
        self.assertEqual(ext, '.webp')
        self.assertLess(len(data), len(source))
        with art.Image.open(BytesIO(data)) as image:
            self.assertEqual(image.convert('RGBA').tobytes(), bytes([90, 23, 88, 255]) * 1024)

    @unittest.skipUnless(art.Image, 'Pillow optional')
    def test_keep_png_when_premultiplication_can_round_differently(self):
        self.assertTrue(art.exact_premultiplication(bytes([255, 0, 255, 19, 39, 2, 99, 0])))
        self.assertTrue(art.exact_premultiplication(bytes([51, 102, 153, 5])))
        self.assertFalse(art.exact_premultiplication(bytes([39, 39, 39, 23])))
        source = art.png(ozt(32, [(39, 39, 39, 23)] * 1024))
        data, ext = art.smallest(source)
        self.assertEqual(ext, '.png')
        with art.Image.open(BytesIO(data)) as image:
            self.assertEqual(image.convert('RGBA').tobytes(), bytes([39, 39, 39, 23]) * 1024)

    @unittest.skipUnless(art.Image, 'Pillow optional')
    def test_invalid_webp_does_not_undo_a_smaller_png(self):
        pixels = [(x, y, x+y, 0) for y in range(32) for x in range(32)]
        source = art.png(ozt(32, pixels))
        original = art.Image.Image.save
        altered = BytesIO()
        art.Image.new('RGBA', (32, 32), (0, 0, 0, 0)).save(altered, 'PNG')
        for mistake in ('missing', 'larger', 'invisible RGB lost'):
            attempted = []

            def save(image, output, codec, **options):
                if codec == 'PNG':
                    return original(image, output, codec, **options)
                attempted.append(codec)
                if mistake == 'missing':
                    raise KeyError('WEBP')
                output.write(source if mistake == 'larger' else altered.getvalue())

            with self.subTest(mistake=mistake), patch.object(art.Image.Image, 'save', save):
                data, ext = art.smallest(source)
                self.assertEqual(attempted, ['WEBP'])
                self.assertEqual(ext, '.png')
                self.assertLess(len(data), len(source))
                self.assertLess(len(altered.getvalue()), len(data))
                with art.Image.open(BytesIO(data)) as result:
                    self.assertEqual(result.convert('RGBA').tobytes(), b''.join(map(bytes, pixels)))

    @unittest.skipUnless(art.Image, 'Pillow optional')
    def test_exact_round_trip(self):
        for size in (64, 128):
            gradient = [(x, y, (x+y) % 256, 0 if x % 2 else 255)
                        for y in range(size) for x in range(size)]
            for pixels in ([icon(), gradient] if size == 64 else [gradient]):
                for depth in (3, 4):
                    for top in (True, False):
                        with self.subTest(size=size, depth=depth, top=top):
                            source = art.png(ozt(size, pixels, depth, top))
                            data, _ = art.smallest(source)
                            self.assertLessEqual(len(data), len(source))
                            with art.Image.open(BytesIO(data)) as image:
                                self.assertEqual(image.size, (size, size))
                                expected = [(r, g, b, a if depth == 4 else 255)
                                            for r, g, b, a in pixels]
                                self.assertEqual(image.convert('RGBA').tobytes(),
                                                 b''.join(map(bytes, expected)))


class CacheTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / '.git').mkdir()
        self.first = self.root / 'Data/Interface/Bar.OZT'
        self.second = self.root / 'Data/World1/mini_map.OZT'
        self.dest = self.root / 'public/munew-sprites'
        self.index = self.dest / 'index.json'
        for file in (self.first, self.second):
            file.parent.mkdir(parents=True)
            file.write_bytes(ozt(64, icon()))

    def pack(self, count):
        with patch.object(art, 'png', wraps=art.png) as convert:
            art.pack_art(self.root)
            self.assertEqual(convert.call_count, count)
        return json.loads(self.index.read_text())

    def test_deduplicate_rename_and_retire(self):
        entries = self.pack(1)
        self.assertEqual(entries['interface/bar.ozt'], entries['world1/mini_map.ozt'])
        file = self.dest / entries['interface/bar.ozt']
        stamp = self.index.stat().st_mtime_ns
        self.pack(0)
        self.assertEqual(self.index.stat().st_mtime_ns, stamp)
        self.first.rename(self.first.with_name('Hat.OZT'))
        self.second.unlink()
        self.assertEqual(self.pack(0), {'interface/hat.ozt': file.name})
        self.first.with_name('Hat.OZT').write_bytes(b'invalid')
        self.assertEqual(self.pack(1), {})
        self.assertFalse(file.exists())

    def test_corrupt_output_regenerated_once(self):
        file = self.dest / self.pack(1)['interface/bar.ozt']
        data = file.read_bytes()
        file.write_bytes(b'truncated')
        self.pack(1)
        self.assertEqual(file.read_bytes(), data)

    def test_old_cache_cannot_disable_the_extra_lossless_trial(self):
        self.pack(1)
        cache = self.root / '.git/munew-art.json'
        key, name = next(iter(json.loads(cache.read_text()).items()))
        codec = getattr(art.Image, '__version__', 'png')
        old_key = f"v2:{codec}:{key.rsplit(':', 1)[-1]}"
        cache.write_text(json.dumps({old_key: name}))
        self.pack(1)
        self.pack(0)

    def test_changed_alias_does_not_replace_other(self):
        before = self.pack(1)
        self.first.write_bytes(ozt(64, [(1, 2, 3, 4)] * 4096))
        after = self.pack(1)
        self.assertNotEqual(before['interface/bar.ozt'], after['interface/bar.ozt'])
        self.assertEqual(before['world1/mini_map.ozt'], after['world1/mini_map.ozt'])
        self.assertTrue(all(art.generated(self.dest, name) for name in after.values()))

    def test_failed_conversion_leaves_manifest_and_target_intact(self):
        file = self.dest / self.pack(1)['interface/bar.ozt']
        manifest = self.index.read_bytes()
        other = self.root / 'unrelated'
        other.write_bytes(b'untouched')
        file.unlink()
        file.symlink_to(other)
        with self.assertRaises(ValueError):
            art.pack_art(self.root)
        self.assertEqual(other.read_bytes(), b'untouched')
        self.assertEqual(self.index.read_bytes(), manifest)

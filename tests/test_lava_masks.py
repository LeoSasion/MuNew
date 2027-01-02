"""Check the decoded shipping textures, including faint tails and WebP quantization."""
from pathlib import Path
import unittest

try:
    from PIL import Image, ImageChops
except ImportError:
    Image = None


ROOT = Path(__file__).resolve().parents[1]
MAPS = ROOT / 'client/src/common/munew-dark-soul'
SOURCE = ROOT / 'tools/dark-soul-source'
PARTS = ('armor', 'helm', 'gloves', 'pants', 'boots', 'mantle')


@unittest.skipIf(Image is None, 'Pillow required to decode the WebP masks')
class LavaMasks(unittest.TestCase):
    def test_lava_is_recessed(self):
        for part in PARTS:
            with self.subTest(part=part):
                name = part + '-emit.webp'
                original = Image.open(SOURCE / name).convert('RGB')
                core = Image.open(MAPS / name).convert('RGB')
                atlas = Image.open(MAPS / (part + '-flow.webp')).convert('RGB')
                w, h = core.size
                self.assertEqual(original.size, core.size)
                self.assertEqual(atlas.size, (w * 2, h))
                self.assertIsNone(ImageChops.subtract(core, original).getbbox())
                self.assertIsNotNone(ImageChops.subtract(original, core).getbbox())

                # Include a one-byte glow in any channel. The right panel's
                # signed distance is 20*R - 3 in original emission texels.
                r, g, b = core.split()
                lit = ImageChops.lighter(ImageChops.lighter(r, g), b).point(
                    lambda v: 255 if v else 0)
                distance, depth, _ = atlas.crop((w, 0, 2 * w, h)).split()
                opened = distance.point(lambda v: 255 if 20 * v > 3 * 255 else 0)
                inset = distance.point(lambda v: 255 if 20 * v > 4 * 255 else 0)
                self.assertGreater(lit.histogram()[255], 0)
                self.assertLess(lit.histogram()[255], opened.histogram()[255])
                self.assertIsNone(ImageChops.subtract(lit, inset).getbbox())

                # Hard surfaces use 1–5 cm. The cloth has no physical cavity.
                bins = depth.histogram(mask=lit)
                self.assertEqual(sum(bins[1:51]), 0)
                if part != 'mantle':
                    self.assertEqual(bins[0], 0)
                if part == 'armor':
                    self.assertGreater(bins[255], 0)

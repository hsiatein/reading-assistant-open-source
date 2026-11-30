"""Pixel-equivalence and fast-backend selection; GPU acceptance is recorded separately."""
import base64
import importlib.util
import io
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from PIL import Image, ImageOps

source = Path(__file__).resolve().parents[1]/'ocr-container/server.py'
spec = importlib.util.spec_from_file_location('ocr_fast_test', source)
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class FastPathTests(unittest.TestCase):
    def test_opaque_shortcut_preserves_pixels_and_transparency(self):
        rgb = Image.new('RGB', (37, 23), (30, 140, 230))
        rgba = Image.new('RGBA', (37, 23), (30, 140, 230, 85))
        palette = Image.new('P', (37, 23), 0)
        palette.putpalette([30, 140, 230] + [0, 0, 0]*255)
        for image, kwargs in [(rgb, {}), (rgba, {}), (rgb, {'transparency': (30, 140, 230)}),
                              (palette, {'transparency': 0}), (rgb.convert('L'), {}),
                              (Image.new('RGB', (2501, 31), 'navy'), {})]:
            with self.subTest(mode=image.mode, options=kwargs, size=image.size):
                buffer = io.BytesIO()
                image.save(buffer, format='PNG', **kwargs)
                raw = buffer.getvalue()
                with Image.open(io.BytesIO(raw)) as original:
                    original.load()
                    old = ImageOps.exif_transpose(original).convert('RGBA')
                    expected = Image.new('RGBA', old.size, 'white')
                    expected.alpha_composite(old)
                    expected = expected.convert('RGB')
                    expected.thumbnail((2400, 2400), Image.Resampling.LANCZOS)
                actual = server.decode_image(base64.b64encode(raw).decode())
                self.assertEqual((actual.size, actual.tobytes()), (expected.size, expected.tobytes()))

    def test_jpeg_orientation_is_preserved_by_opaque_shortcut(self):
        image = Image.new('RGB', (37, 23), 'white')
        image.paste('red', (0, 0, 12, 23))
        exif = image.getexif()
        exif[274] = 6
        buffer = io.BytesIO()
        image.save(buffer, format='JPEG', exif=exif)
        with Image.open(io.BytesIO(buffer.getvalue())) as original:
            expected = ImageOps.exif_transpose(original).convert('RGB')
        actual = server.decode_image(base64.b64encode(buffer.getvalue()).decode())
        self.assertEqual(actual.size, (23, 37))
        self.assertEqual(actual.tobytes(), expected.tobytes())

    def test_automatic_backend_is_limited_to_validated_rocm_device(self):
        for hip, name, expected in [('7.15','AMD Radeon RX 7900 XTX',True),
                                    (None,'NVIDIA GeForce RTX 4090',False),
                                    ('7.15','AMD Radeon RX 7800 XT',False)]:
            fake = SimpleNamespace(version=SimpleNamespace(hip=hip),
                                   cuda=SimpleNamespace(get_device_name=lambda: name))
            with self.subTest(name=name), patch.object(server,'torch',fake), \
                    patch.object(server,'device','cuda'), patch.object(server,'fast_decode_mode','auto'):
                self.assertEqual(server.fast_decode_enabled(),expected)
                with patch.object(server,'fast_decode_mode','0'):
                    self.assertFalse(server.fast_decode_enabled())
                if not expected:
                    with patch.object(server,'fast_decode_mode','1'), self.assertRaises(RuntimeError):
                        server.fast_decode_enabled()


if __name__ == '__main__':
    unittest.main()

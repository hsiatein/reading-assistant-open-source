import tempfile
import unittest
from pathlib import Path
from fastapi import FastAPI
from fastapi.testclient import TestClient
from app.ui_fonts import install_ui_fonts, VENDOR

class UIFontTests(unittest.TestCase):
    def test_missing_optional_fonts_use_local_open_font_without_broken_requests(self):
        with tempfile.TemporaryDirectory() as folder:
            app=FastAPI();install_ui_fonts(app,Path(folder));client=TestClient(app)
            css=client.get('/_assist/assets/ui-fonts.css')
            self.assertEqual(css.status_code,200)
            self.assertNotIn('/Beaufort-',css.text)
            self.assertIn('Noto Serif SC Variable',css.text)
            self.assertNotIn('https://',css.text)
            self.assertEqual(client.get('/_assist/assets/ui-fonts/Beaufort-Regular.otf').status_code,404)
            name=next(VENDOR.glob('*.woff2')).name
            response=client.get('/_assist/assets/ui-fonts/'+name)
            self.assertEqual(response.headers['content-type'],'font/woff2')
            self.assertEqual(response.content,(VENDOR/name).read_bytes())

    def test_optional_font_whitelist_does_not_expose_adjacent_private_files(self):
        with tempfile.TemporaryDirectory() as folder:
            data=Path(folder);(data/'ui-fonts').mkdir()
            (data/'ui-fonts/Beaufort-Regular.otf').write_bytes(b'OTTO-test')
            (data/'ui-fonts/private.txt').write_text('not a public asset')
            (data/'private.txt').write_text('not a public asset')
            app=FastAPI();install_ui_fonts(app,data);client=TestClient(app)
            css=client.get('/_assist/assets/ui-fonts.css')
            self.assertIn('/Beaufort-Regular.otf',css.text)
            self.assertNotIn('/Beaufort-Bold.otf',css.text)
            response=client.get('/_assist/assets/ui-fonts/Beaufort-Regular.otf')
            self.assertEqual(response.content,b'OTTO-test')
            self.assertEqual(response.headers['content-type'],'font/otf')
            for name in ['private.txt','..%2Fprivate.txt','..%2F..%2Fprivate.txt','source.json']:
                self.assertEqual(client.get('/_assist/assets/ui-fonts/'+name).status_code,404)

if __name__=='__main__':unittest.main()

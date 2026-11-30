import gzip,hashlib,unittest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from app.browser_rust import install_browser_rust,manifest,ASSETS,VERSION

class RustAssets(unittest.TestCase):
    def test_pinned_assets_match_compressed_and_decoded_hashes(self):
        for name,item in manifest()['files'].items():
            data=(ASSETS/item['file']).read_bytes()
            self.assertEqual(hashlib.sha256(data).hexdigest(),item['sha256'],name)
            self.assertEqual(hashlib.sha256(gzip.decompress(data)).hexdigest(),item['decoded_sha256'],name)
    def test_worker_and_frame_keep_opaque_origin_and_fixed_asset_access(self):
        app=FastAPI();install_browser_rust(app)
        with TestClient(app) as client:
            self.assertEqual(client.get('/_assist/assets/rust-browser-worker.js').headers['access-control-allow-origin'],'*')
            policy=client.get('/_assist/assets/rust-browser-frame.html').headers['content-security-policy']
            self.assertIn("sandbox allow-scripts; default-src 'none'",policy);self.assertNotIn('allow-same-origin',policy)
            self.assertIn('connect-src http://testserver/_assist/assets/rust/'+VERSION+'/',policy)
            self.assertEqual(client.get('/_assist/assets/rust/'+VERSION+'/secret').status_code,404)

import gzip,hashlib,unittest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from app.browser_clang import install_browser_clang,manifest,ASSETS,VERSION

class ClangAssets(unittest.TestCase):
    def setUp(self):
        app=FastAPI();install_browser_clang(app);self.client=TestClient(app)
    def test_pinned_gzip_payloads_keep_source_integrity(self):
        data=manifest();self.assertIsNotNone(data)
        for name,item in data['files'].items():
            payload=(ASSETS/item['file']).read_bytes();self.assertEqual(hashlib.sha256(payload).hexdigest(),item['sha256'],name)
            decoded=gzip.decompress(payload) if item['gzip'] else payload
            self.assertEqual(hashlib.sha256(decoded).hexdigest(),item['decoded_sha256'],name)
    def test_static_resources_are_cached_cors_and_frame_cannot_reach_assistant_api(self):
        prefix='/_assist/assets/clang/'+VERSION+'/'
        response=self.client.get(prefix+'memfs.wasm');self.assertEqual(response.status_code,200)
        self.assertTrue(response.content.startswith(b'\x00asm'));self.assertEqual(response.headers['content-encoding'],'gzip')
        self.assertIn('immutable',response.headers['cache-control']);self.assertEqual(response.headers['access-control-allow-origin'],'*')
        self.assertEqual(self.client.get(prefix+'not-provided.wasm').status_code,404)
        policy=self.client.get('/_assist/assets/clang-frame.html').headers['content-security-policy']
        self.assertIn("sandbox allow-scripts; default-src 'none'",policy);self.assertNotIn('allow-same-origin',policy)
        self.assertIn('connect-src http://testserver'+prefix,policy);self.assertNotIn("connect-src 'self'",policy)

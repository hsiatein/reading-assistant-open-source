import hashlib
import unittest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from app.browser_python import install_browser_python, manifest, ASSETS, VERSION


class BrowserPythonTests(unittest.TestCase):
    def setUp(self):
        app=FastAPI();install_browser_python(app);self.client=TestClient(app)

    def test_assets_are_complete_pinned_and_integrity_checked(self):
        data=manifest();self.assertIsNotNone(data)
        self.assertIn('reader-pyodide.js',data['files'])
        for name,digest in data['files'].items():
            self.assertEqual(hashlib.sha256((ASSETS/name).read_bytes()).hexdigest(),digest,name)

    def test_only_manifest_assets_are_served_with_immutable_cache_and_cors(self):
        prefix='/_assist/assets/pyodide/'+VERSION+'/'
        response=self.client.get(prefix+'pyodide-lock.json')
        self.assertEqual(response.status_code,200)
        self.assertIn('immutable',response.headers['cache-control'])
        self.assertEqual(response.headers['access-control-allow-origin'],'*')
        self.assertEqual(self.client.get(prefix+'private.json').status_code,404)
        self.assertEqual(self.client.get('/_assist/assets/pyodide/other/pyodide-lock.json').status_code,404)

    def test_frame_does_not_grant_reader_origin_or_general_network_access(self):
        response=self.client.get('/_assist/assets/pyodide-frame.html')
        policy=response.headers['content-security-policy']
        self.assertIn('sandbox allow-scripts;',policy)
        self.assertNotIn('allow-same-origin',policy)
        self.assertIn('connect-src http://testserver/_assist/assets/pyodide/'+VERSION+'/',policy)
        self.assertNotIn('connect-src *',policy)

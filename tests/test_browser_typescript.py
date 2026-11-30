import hashlib
import json
import unittest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from app.browser_typescript import ASSETS, VERSION, install_browser_typescript


class TypeScriptAssets(unittest.TestCase):
    def test_compiler_is_pinned_cached_and_cannot_make_network_requests(self):
        app=FastAPI();install_browser_typescript(app);client=TestClient(app)
        response=client.get('/_assist/assets/typescript/'+VERSION+'/typescript-worker.js')
        self.assertEqual(response.status_code,200)
        manifest=json.loads((ASSETS/'manifest.json').read_text())
        self.assertEqual(hashlib.sha256(response.content).hexdigest(),manifest['files']['typescript-worker.js'])
        self.assertIn('immutable',response.headers['cache-control'])
        self.assertIn("connect-src 'none'",response.headers['content-security-policy'])
        self.assertEqual(client.get('/_assist/assets/typescript/other/typescript-worker.js').status_code,404)
        self.assertEqual(client.get('/_assist/assets/typescript/'+VERSION+'/private.json').status_code,404)

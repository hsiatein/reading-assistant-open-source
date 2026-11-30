import os
import unittest
from unittest.mock import patch
import httpx
from fastapi import HTTPException
from app.python_api import PythonRunner


class CodeTransportTests(unittest.IsolatedAsyncioTestCase):
    async def test_remote_url_preserves_language_prefix_and_internal_header(self):
        seen = []
        async def handle(request):
            seen.append(request)
            return httpx.Response(200, json={'ready': True})
        with patch.dict(os.environ, {'JULIA_RUNNER_URL': 'http://worker.test:19888/julia/'}), \
             patch('app.python_api.httpx.AsyncHTTPTransport', return_value=httpx.MockTransport(handle)):
            runner = PythonRunner('JULIA_RUNNER_SOCKET', '/julia-control/julia.sock', 'Julia')
            self.assertTrue((await runner.request('POST', '/sessions', {'code': 'println(1)'}))['ready'])
        self.assertEqual(str(seen[0].url), 'http://worker.test:19888/julia/sessions')
        self.assertEqual(seen[0].headers['x-book-assistant'], '1')
        self.assertNotIn('origin', seen[0].headers)

    async def test_offline_worker_is_an_actionable_503(self):
        async def handle(request):
            raise httpx.ConnectError('offline', request=request)
        with patch.dict(os.environ, {'JULIA_RUNNER_URL': 'http://worker.test:19888/julia'}), \
             patch('app.python_api.httpx.AsyncHTTPTransport', return_value=httpx.MockTransport(handle)):
            runner = PythonRunner('JULIA_RUNNER_SOCKET', '/julia-control/julia.sock', 'Julia')
            with self.assertRaises(HTTPException) as error:
                await runner.request('GET', '/healthz')
            self.assertEqual(error.exception.status_code, 503)
            self.assertIn('Julia', error.exception.detail)
